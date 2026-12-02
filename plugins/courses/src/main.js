import { el, lifetime, message, icons, percent, createKit } from './ui.js';
import { openQuiz } from './quiz.js';
import { openTrainer } from './trainer.js';
import { openItems } from './items.js';
import { createSpeech, registerSayBlock } from './speech.js';

const SUBJECT_LABELS = { language: 'Language', 'text-study': 'Text study', 'maths-science': 'Maths & science', general: 'General' };
const UNIT_STATUS = {
  mastered: ['Already known', 'var(--muted-foreground, #888)'], unplanned: ['Not planned yet', 'var(--muted-foreground, #888)'],
  planning: ['Planning lessons…', '#d97706'], ready: ['Ready', '#2563eb'], 'in-progress': ['In progress', '#2563eb'],
  quiz: ['Quiz to take', '#d97706'], complete: ['Complete', '#16a34a'],
};
const LESSON_GLYPH = { todo: '○', active: '◐', done: '●', skipped: '–' };
const LESSON_STATUS = { todo: 'Not started', active: 'In progress', done: 'Done', skipped: 'Skipped' };
const EXPANDED_KEY = 'lh.courses.expanded';
function loadExpanded() { try { return new Set(JSON.parse(globalThis.localStorage.getItem(EXPANDED_KEY) || '[]')); } catch { return new Set(); } }
function saveExpanded(set) { try { globalThis.localStorage.setItem(EXPANDED_KEY, JSON.stringify([...set].slice(-400))); } catch { /* convenience only */ } }

export function activate(ctx) {
  for (const capability of ['mountMarkdown', 'mountButton', 'mountBadge', 'openDialog', 'openSurface', 'openMenu', 'mountSettingsRows']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(`Courses requires a newer LearnHarness host with ctx.ui.${capability}.`);
  }
  if (typeof ctx.app?.startSession !== 'function') throw new Error('Courses requires a LearnHarness host that lets plugins start sessions (ctx.app.startSession).');
  const kit = createKit(ctx);
  let snapshot = null, refreshing = null, refreshAgain = false;
  const speech = createSpeech(ctx, () => snapshot?.settings);
  const observers = new Set(), registrations = [];
  const publish = value => {
    if (!value || ctx.signal.aborted || (snapshot && value.revision < snapshot.revision)) return;
    snapshot = value; ctx.refreshActions?.(); speech.settingsChanged();
    for (const observer of observers) observer(value);
  };
  const report = error => { for (const observer of observers) observer(null, message(error)); };
  // Session top-bar buttons need current state even while no Courses screen is open.
  const refresh = () => {
    if (ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try { publish(await ctx.call('get-state')); } catch (error) { report(error); }
      } while (refreshAgain && !ctx.signal.aborted);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => {
    observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true });
    if (snapshot) fn(snapshot); void refresh();
  };
  async function mutate(operation, input) { publish(await ctx.call(operation, input)); }

  // ── starting native sessions ──────────────────────────────────────────────
  /** Create the session, link it to its course record, then open it. */
  async function launch(start, bind) {
    const id = await ctx.app.startSession({ prompt: start.prompt, title: start.title, ...(start.kind ? { kind: start.kind } : {}) });
    try { publish(await bind(id)); }
    catch (error) { throw new Error(`${message(error)} An empty session was created but not linked to the course; you can delete it from the sidebar.`); }
    ctx.app.openSession(id);
  }
  async function openIntake(courseId) {
    const opened = await ctx.call('open-intake', { courseId });
    if (opened.chatId) ctx.app.openSession(opened.chatId);
    else await launch(opened.start, chatId => ctx.call('bind-intake', { courseId, chatId }));
  }
  async function openLesson(lessonId) {
    const opened = await ctx.call('open-lesson', { lessonId });
    if (opened.chatId) ctx.app.openSession(opened.chatId);
    else await launch(opened.start, chatId => ctx.call('bind-lesson', { lessonId, chatId }));
  }
  async function openExam(unitId) {
    const opened = await ctx.call('open-exam', { unitId });
    await launch(opened.start, chatId => ctx.call('bind-exam', { unitId, chatId }));
  }
  async function createCourse(goal, sourceChatId) {
    const created = await ctx.call('create-course', { goal, ...(sourceChatId ? { sourceChatId } : {}) });
    void refresh();
    await launch(created, chatId => ctx.call('bind-intake', { courseId: created.courseId, chatId }));
  }

  // ── the Courses page ──────────────────────────────────────────────────────
  function mountHome(container, hostSignal) {
    const view = lifetime(hostSignal, ctx.signal), signal = view.signal;
    const root = el('div', 'cr-root cr-home'); container.append(root);
    const header = el('div', 'cr-header'), error = el('p', 'cr-error'), list = el('div', 'cr-courses');
    error.setAttribute('role', 'alert');
    // The host top bar already shows the page title.
    const headerActions = el('div', 'cr-actions'); header.append(headerActions);
    root.append(header, error, list);
    const expanded = loadExpanded();
    let showArchived = false, render = lifetime(signal);
    const showError = cause => { if (!signal.aborted) error.textContent = cause ? message(cause) : ''; };
    const guarded = action => async (...args) => { showError(''); try { await action(...args); } catch (cause) { showError(cause); } };
    const toggle = id => { if (expanded.has(id)) expanded.delete(id); else expanded.add(id); saveExpanded(expanded); if (snapshot) draw(snapshot); };

    const reviewAll = kit.button(headerActions, 'Review', () => review(null), signal);
    kit.button(headerActions, 'New vocabulary list', () => newListDialog(), signal);
    kit.button(headerActions, 'New course', () => newCourseDialog(), signal, { variant: 'default', icon: icons.plus });
    const review = course => openTrainer({ ctx, kit, speech, courseId: course?.id ?? null, title: course?.title ?? null, signal, getSettings: () => snapshot?.settings, onChanged: () => { void refresh(); } });
    const browse = course => openItems({ ctx, kit, speech, course, signal, onChanged: () => { void refresh(); }, review: () => review(course) });
    function newListDialog() {
      kit.dialog('New vocabulary list', signal, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', 'A list of words and phrases to review on their own, without lessons. Add entries by hand or paste them from a spreadsheet or another flashcard app.'));
        const title = kit.field(body, 'Name', ''); title.setAttribute('data-plugin-initial-focus', ''); title.placeholder = 'Damascene: words from the app';
        const language = kit.field(body, 'Language tag (for audio, optional)', ''); language.placeholder = 'ar-SY, fa-IR, he…';
        kit.button(actions, 'Create', run(async () => { await mutate('create-list', { title: title.value, language: language.value }); close(); }), ds, { variant: 'default' });
      });
    }
    const archivedButton = kit.button(headerActions, 'Show archived', () => { showArchived = !showArchived; archivedButton.update({ label: showArchived ? 'Hide archived' : 'Show archived' }); if (snapshot) draw(snapshot); }, signal, { variant: 'ghost' });

    function newCourseDialog() {
      kit.dialog('New course', signal, ({ root: body, actions, signal: ds, run }) => {
        body.append(el('p', 'cr-muted', 'Say what you want to be able to do, and anything about where you are now. A short assessment follows, then a course outline for you to approve.'));
        const goal = kit.field(body, 'What do you want to learn?', '', 'textarea');
        goal.placeholder = 'For example: hold everyday conversations in Damascene Arabic. I finished two units of an app course and can read the script.';
        goal.setAttribute('data-plugin-initial-focus', ''); goal.dir = 'auto';
        const source = kit.field(body, 'Build on an earlier session (optional)', '', 'select');
        source.append(Object.assign(el('option', '', 'Start fresh'), { value: '' }));
        ctx.call('list-sessions').then(sessions => {
          if (ds.aborted) return;
          for (const session of sessions) source.append(Object.assign(el('option', '', session.title), { value: session.id }));
        }).catch(() => { /* the course can still start fresh */ });
        body.append(el('p', 'cr-muted', 'Choosing a session lets the course pick up where that session stopped, without re-testing what it already showed.'));
        kit.button(actions, 'Start', run(async () => {
          if (!goal.value.trim()) throw new Error('Say what you want to learn first.');
          await createCourse(goal.value, source.value || null);
        }), ds, { variant: 'default' });
      });
    }
    function renameDialog(course) {
      kit.dialog('Rename course', signal, ({ root: body, actions, signal: ds, run, close }) => {
        const title = kit.field(body, 'Title', course.title); title.setAttribute('data-plugin-initial-focus', '');
        kit.button(actions, 'Save', run(async () => { await mutate('update-course', { courseId: course.id, title: title.value }); close(); }), ds, { variant: 'default' });
      });
    }
    function deleteDialog(course) {
      kit.dialog('Delete course', signal, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', '', `Delete “${course.title}”? Its outline, lesson records, quiz results and ${course.review.total} review items are removed. This cannot be undone.`));
        body.append(el('p', 'cr-muted', 'The sessions themselves and your knowledge graph are not deleted.'));
        kit.button(actions, 'Delete course', run(async () => { await mutate('delete-course', { courseId: course.id }); close(); }), ds, { variant: 'destructive' });
      });
    }
    function profileDialog(course) {
      kit.dialog('Learner profile', signal, ({ root: body, signal: ds }) => {
        body.append(el('p', 'cr-muted', 'Written at the course intake. Every lesson is planned and taught from this.'));
        kit.markdown(body, course.profile || '_No profile yet._', ds);
        if (course.teachingNotes) { body.append(el('h3', 'cr-subheading', 'Teaching notes')); kit.markdown(body, course.teachingNotes, ds); }
      }, 'Close');
    }

    function nextStep(parent, course, rs) {
      const next = course.next, row = el('div', 'cr-next'); parent.append(row);
      const unit = next.unitId ? course.modules.flatMap(m => m.units).find(u => u.id === next.unitId) : null;
      const primary = { variant: 'default', icon: icons.next };
      if (next.type === 'intake') kit.button(row, next.chatId ? 'Continue course setup' : 'Start course setup', guarded(() => openIntake(course.id)), rs, primary);
      else if (next.type === 'plan') {
        kit.button(row, next.failed ? `Retry planning: ${unit.title}` : `Plan lessons: ${unit.title}`, guarded(() => mutate('plan-unit', { unitId: unit.id })), rs, primary);
        if (unit.plan.error) row.append(el('span', 'cr-error', unit.plan.error));
      } else if (next.type === 'planning') {
        row.append(el('span', 'cr-working', `Planning the lessons of “${unit.title}”… ${unit.plan.activity && !['running', 'queued'].includes(unit.plan.activity) ? unit.plan.activity : 'This usually takes a minute or two.'}`));
        kit.button(row, 'Cancel', guarded(() => mutate('cancel-job', { unitId: unit.id, kind: 'plan' })), rs, { variant: 'ghost' });
      } else if (next.type === 'lesson') {
        const lesson = unit.lessons.find(l => l.id === next.lessonId);
        kit.button(row, `${next.resume ? 'Continue' : 'Start'} lesson: ${lesson.title}`, guarded(() => openLesson(lesson.id)), rs, primary);
      } else if (next.type === 'quiz') quizControls(row, unit, rs, true);
      else row.append(el('span', 'cr-right', 'Course complete.'));
    }
    function quizControls(row, unit, rs, primary) {
      const q = unit.quiz, emphasis = primary ? { variant: 'default', icon: icons.next } : {};
      const open = () => openQuiz({ ctx, kit, unitId: unit.id, signal, onChanged: () => { void refresh(); }, startLesson: openLesson });
      if (q.status === 'ready') kit.button(row, q.attempts.length ? `Unit quiz (${percent(q.attempts.at(-1).score)}${q.passed ? ', passed' : ''})` : primary ? `Take unit quiz: ${unit.title}` : 'Take unit quiz', open, rs, q.passed ? {} : emphasis);
      else if (q.status === 'generating') {
        row.append(el('span', 'cr-working', 'Preparing the unit quiz…'));
        kit.button(row, 'Cancel', guarded(() => mutate('cancel-job', { unitId: unit.id, kind: 'quiz' })), rs, { variant: 'ghost' });
      } else if (unit.lessons.some(l => l.status === 'done')) {
        kit.button(row, q.status === 'failed' ? 'Retry generating quiz' : primary ? `Generate unit quiz: ${unit.title}` : 'Generate unit quiz', guarded(() => mutate('generate-quiz', { unitId: unit.id })), rs, emphasis);
        if (q.error) row.append(el('span', 'cr-error', q.error));
      }
    }

    function lessonRow(parent, course, unit, lesson, index, rs) {
      const row = el('div', `cr-lesson cr-lesson-${lesson.status}`); parent.append(row);
      const head = el('div', 'cr-lesson-head'); row.append(head);
      const isNext = course.next.lessonId === lesson.id;
      const name = el('button', 'cr-lesson-name'); name.type = 'button'; name.setAttribute('aria-expanded', String(expanded.has(lesson.id)));
      name.append(el('span', 'cr-glyph', LESSON_GLYPH[lesson.status]), el('span', 'cr-lesson-title', `${index + 1}. ${lesson.title}`));
      name.title = LESSON_STATUS[lesson.status];
      name.addEventListener('click', () => toggle(lesson.id), { signal: rs });
      head.append(name);
      if (lesson.kind !== 'lesson') kit.badge(head, lesson.kind === 'repair' ? 'Repair' : 'Review', '#d97706', rs);
      const controls = el('div', 'cr-row-actions'); head.append(controls);
      if (lesson.status === 'active' && lesson.chatId) kit.button(controls, 'Continue', guarded(() => openLesson(lesson.id)), rs, isNext ? { variant: 'default' } : {});
      else if (lesson.status === 'done' && lesson.chatId) kit.button(controls, 'Open', guarded(() => openLesson(lesson.id)), rs, { variant: 'ghost' });
      else if (lesson.status !== 'done') kit.button(controls, lesson.status === 'skipped' ? 'Take anyway' : 'Start', guarded(() => openLesson(lesson.id)), rs, isNext ? { variant: 'default' } : {});
      kit.button(controls, 'Lesson options', anchor => {
        kit.menu(anchor, [
          lesson.status === 'done' || lesson.status === 'active' ? { key: 'repeat', label: 'Repeat lesson (new session)', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'todo' })) } : null,
          lesson.status === 'todo' || lesson.status === 'active' ? { key: 'skip', label: 'Skip lesson', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'skipped' })) } : null,
          lesson.status === 'skipped' ? { key: 'unskip', label: 'Restore lesson', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'todo' })) } : null,
          lesson.status !== 'done' ? { key: 'done', label: 'Mark as done', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'done' })) } : null,
        ], rs);
      }, rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      if (!expanded.has(lesson.id)) return;
      const detail = el('div', 'cr-lesson-detail'); row.append(detail);
      detail.append(el('p', '', lesson.goal));
      const targets = el('ul', 'cr-targets');
      const outcomes = new Map((lesson.outcome?.targets ?? []).map(t => [t.targetId, t]));
      for (const target of lesson.targets) {
        const outcome = outcomes.get(target.id), item = el('li');
        item.append(el('span', '', target.label));
        if (outcome) item.append(el('span', `cr-outcome cr-outcome-${outcome.outcome}`, outcome.outcome));
        if (target.detail) item.append(el('span', 'cr-muted cr-target-detail', target.detail));
        if (outcome?.note) item.append(el('span', 'cr-muted cr-target-detail', `Note: ${outcome.note}`));
        targets.append(item);
      }
      detail.append(targets);
      if (lesson.outcome?.summary) detail.append(el('p', 'cr-muted', `Outcome: ${lesson.outcome.summary}`));
      if (lesson.outcome?.itemIds?.length) detail.append(el('p', 'cr-muted', `${lesson.outcome.itemIds.length} review item${lesson.outcome.itemIds.length === 1 ? '' : 's'} added from this lesson.`));
      if (lesson.chatMissing) detail.append(el('p', 'cr-muted', 'The session for this lesson was deleted.'));
    }

    function unitBlock(parent, course, moduleIndex, unit, unitIndex, rs) {
      const block = el('div', `cr-unit cr-unit-${unit.status}`); parent.append(block);
      const head = el('div', 'cr-unit-head'); block.append(head);
      const open = expanded.has(unit.id) || (course.next.unitId === unit.id && !expanded.has(`closed:${unit.id}`));
      const name = el('button', 'cr-unit-name'); name.type = 'button'; name.setAttribute('aria-expanded', String(open));
      name.append(el('span', 'cr-chevron', open ? '▾' : '▸'), el('span', '', `Unit ${moduleIndex + 1}.${unitIndex + 1}: ${unit.title}`));
      name.addEventListener('click', () => {
        // The current unit opens by default; remember an explicit close too.
        if (open) { expanded.delete(unit.id); expanded.add(`closed:${unit.id}`); } else { expanded.add(unit.id); expanded.delete(`closed:${unit.id}`); }
        saveExpanded(expanded); draw(snapshot);
      }, { signal: rs });
      head.append(name);
      const [label, color] = UNIT_STATUS[unit.status];
      kit.badge(head, label, color, rs);
      const done = unit.lessons.filter(l => l.status === 'done' || l.status === 'skipped').length;
      if (unit.lessons.length) head.append(el('span', 'cr-muted', `${done}/${unit.lessons.length} lessons`));
      const controls = el('div', 'cr-row-actions'); head.append(controls);
      const started = unit.lessons.some(l => l.status !== 'todo');
      kit.button(controls, 'Unit options', anchor => {
        kit.menu(anchor, [
          !started && !unit.mastered && unit.plan.status !== 'planning' ? { key: 'plan', label: unit.plan.status === 'ready' ? 'Plan lessons again' : 'Plan lessons', onSelect: guarded(() => mutate('plan-unit', { unitId: unit.id })) } : null,
          !started ? { key: 'mastered', label: unit.mastered ? 'Include this unit in the course' : 'I already know this — skip unit', onSelect: guarded(() => mutate('set-unit-mastered', { unitId: unit.id, mastered: !unit.mastered })) } : null,
          unit.lessons.some(l => l.status === 'done') ? { key: 'exam', label: 'Start an AI examiner session', onSelect: guarded(() => openExam(unit.id)) } : null,
          unit.quiz.status === 'ready' ? { key: 'requiz', label: 'Write a new quiz', onSelect: guarded(() => mutate('generate-quiz', { unitId: unit.id })) } : null,
          unit.status === 'quiz' ? { key: 'waive', label: 'Skip the quiz for this unit', onSelect: guarded(() => mutate('waive-quiz', { unitId: unit.id, waived: true })) } : null,
          unit.quiz.waived ? { key: 'unwaive', label: 'Bring back the unit quiz', onSelect: guarded(() => mutate('waive-quiz', { unitId: unit.id, waived: false })) } : null,
        ], rs);
      }, rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      if (!open) return;
      const body = el('div', 'cr-unit-body'); block.append(body);
      if (unit.summary) body.append(el('p', 'cr-muted', unit.summary));
      const objectives = el('ul', 'cr-objectives');
      for (const objective of unit.objectives) objectives.append(el('li', '', objective));
      body.append(objectives);
      if (unit.status === 'planning') body.append(el('p', 'cr-working', 'Planning lessons…'));
      else if (unit.plan.status === 'failed') body.append(el('p', 'cr-error', unit.plan.error || 'Lesson planning failed.'));
      else if (unit.status === 'unplanned') body.append(el('p', 'cr-muted', 'Lessons are planned when you reach this unit, from how the earlier lessons went.'));
      const lessons = el('div', 'cr-lessons'); body.append(lessons);
      unit.lessons.forEach((lesson, index) => lessonRow(lessons, course, unit, lesson, index, rs));
      // The quiz belongs to the end of the unit; show it once the lessons are finished or it already exists.
      if (unit.status === 'quiz' || unit.status === 'complete' || unit.quiz.status !== 'none') {
        const row = el('div', 'cr-quiz-row'); body.append(row);
        row.append(el('span', 'cr-glyph', unit.quiz.passed ? '●' : '◇'), el('span', 'cr-lesson-title', 'Unit quiz'));
        if (unit.quiz.waived) row.append(el('span', 'cr-muted', 'skipped'));
        const controls2 = el('div', 'cr-row-actions'); row.append(controls2);
        quizControls(controls2, unit, rs, false);
        for (const exam of unit.exams) {
          const examRow = el('div', 'cr-quiz-row'); body.append(examRow);
          examRow.append(el('span', 'cr-glyph', exam.report ? '●' : '◐'), el('span', 'cr-lesson-title', 'AI examiner session'));
          if (exam.report) examRow.append(el('span', 'cr-muted', exam.report.summary));
          const examControls = el('div', 'cr-row-actions'); examRow.append(examControls);
          kit.button(examControls, 'Open', () => ctx.app.openSession(exam.chatId), rs, { variant: 'ghost' });
        }
      }
    }

    // The most recently used course is open unless it was explicitly closed.
    function courseCard(course, rs, openByDefault) {
      const card = el('section', 'cr-course'); list.append(card);
      const open = expanded.has(course.id) || (openByDefault && !expanded.has(`closed:${course.id}`));
      const head = el('div', 'cr-course-head'); card.append(head);
      const name = el('button', 'cr-course-name'); name.type = 'button'; name.setAttribute('aria-expanded', String(open));
      name.append(el('span', 'cr-chevron', open ? '▾' : '▸'), el('span', '', course.title));
      name.addEventListener('click', () => {
        if (open) { expanded.delete(course.id); expanded.add(`closed:${course.id}`); } else { expanded.add(course.id); expanded.delete(`closed:${course.id}`); }
        saveExpanded(expanded); draw(snapshot);
      }, { signal: rs });
      head.append(name);
      if (course.status === 'list') kit.badge(head, 'Vocabulary list', undefined, rs);
      else if (course.status !== 'intake') kit.badge(head, SUBJECT_LABELS[course.subject] ?? course.subject, undefined, rs);
      if (course.archived) kit.badge(head, 'Archived', undefined, rs);
      const controls = el('div', 'cr-row-actions'); head.append(controls);
      kit.button(controls, 'Course options', anchor => {
        kit.menu(anchor, [
          { key: 'rename', label: 'Rename…', onSelect: () => renameDialog(course) },
          course.status !== 'intake' ? { key: 'items', label: 'Review items…', onSelect: () => browse(course) } : null,
          course.profile ? { key: 'profile', label: 'View learner profile', onSelect: () => profileDialog(course) } : null,
          course.intakeChatId ? { key: 'intake', label: 'Open the setup session', onSelect: () => ctx.app.openSession(course.intakeChatId) } : null,
          { key: 'archive', label: course.archived ? 'Unarchive' : 'Archive', onSelect: guarded(() => mutate('update-course', { courseId: course.id, archived: !course.archived })) },
          { key: 'delete', label: 'Delete…', onSelect: () => deleteDialog(course) },
        ], rs);
      }, rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      if (course.status === 'list') {
        const row = el('div', 'cr-next'); card.append(row);
        const r = course.review;
        row.append(el('span', r.due || r.fresh ? 'cr-due' : 'cr-muted', r.total ? `${r.total} items · ${r.due} due · ${r.fresh} new today` : 'No entries yet.'));
        if (r.due || r.fresh) kit.button(row, 'Review', () => review(course), rs, { variant: 'default', icon: icons.next });
        kit.button(row, r.total ? 'Browse and add' : 'Add entries', () => browse(course), rs, r.total ? {} : { variant: 'default' });
        return;
      }
      if (course.status === 'intake') card.append(el('p', 'cr-goal', course.goal), el('p', 'cr-muted', 'Setting up: finish the short assessment and approve the outline in the setup session. The course appears here once the outline is saved.'));
      else {
        card.append(el('p', 'cr-goal', course.goal));
        const p = course.progress, progress = el('div', 'cr-progress'), bar = el('div', 'cr-bar'), fill = el('i');
        fill.style.width = `${p.unitsTotal ? (p.unitsDone / p.unitsTotal) * 100 : 0}%`; bar.append(fill);
        progress.append(bar, el('span', 'cr-muted', `${p.unitsDone} of ${p.unitsTotal} units · ${p.lessonsDone} lesson${p.lessonsDone === 1 ? '' : 's'} done`));
        card.append(progress);
        if (course.review.total) {
          const r = course.review, reviewRow = el('div', 'cr-review-row'); card.append(reviewRow);
          reviewRow.append(el('span', r.due ? 'cr-due' : 'cr-muted', r.due ? `${r.due} of ${r.total} review items due. Your next lesson opens with some of them, or review now.` : `${r.total} review items, none due.`));
          if (r.due || r.fresh) kit.button(reviewRow, 'Review now', () => review(course), rs);
          kit.button(reviewRow, 'Items', () => browse(course), rs, { variant: 'ghost' });
        }
      }
      nextStep(card, course, rs);
      if (!open || course.status === 'intake') return;
      course.modules.forEach((module, moduleIndex) => {
        const section = el('div', 'cr-module'); card.append(section);
        section.append(el('h3', 'cr-module-title', `Module ${moduleIndex + 1}: ${module.title}`));
        if (module.summary) section.append(el('p', 'cr-muted', module.summary));
        module.units.forEach((unit, unitIndex) => unitBlock(section, course, moduleIndex, unit, unitIndex, rs));
      });
    }

    function draw(state) {
      render.abort(); render = lifetime(signal); list.replaceChildren();
      const rs = render.signal;
      const courses = [...state.courses].filter(c => showArchived || !c.archived).sort((a, b) => b.updatedAt - a.updatedAt);
      archivedButton.slot.hidden = !state.courses.some(c => c.archived);
      const dueAll = state.review.due + state.review.fresh;
      reviewAll.slot.hidden = !Object.keys(state.courses).length; reviewAll.update({ label: dueAll ? `Review (${dueAll})` : 'Review', disabled: !dueAll });
      if (!courses.length) {
        const empty = el('div', 'cr-empty');
        empty.append(el('p', '', state.courses.length ? 'All your courses are archived.' : 'No courses yet.'),
          el('p', 'cr-muted', 'A course is a sequence of modules, units and lessons planned from what you already know. Each lesson opens with a short review of earlier material, and each unit ends with a quiz.'));
        list.append(empty); return;
      }
      for (const course of courses) courseCard(course, rs, course === courses[0]);
    }
    observe((state, loadError) => {
      if (signal.aborted) return;
      if (loadError) { showError(loadError); return; }
      draw(state);
    }, signal);
    return () => { view.abort(); root.remove(); };
  }

  // ── settings ──────────────────────────────────────────────────────────────
  function mountSettings(container, hostSignal) {
    const scope = lifetime(hostSignal, ctx.signal), signal = scope.signal;
    const root = el('div', 'cr-root cr-settings'), error = el('p', 'cr-error'), fields = el('div');
    error.setAttribute('role', 'alert'); root.append(fields, error); container.append(root);
    let rows;
    const save = async patch => {
      try { publish(await ctx.call('save-settings', patch)); if (!signal.aborted) error.textContent = ''; }
      catch (cause) { if (!signal.aborted) error.textContent = message(cause); throw cause; }
    };
    const settingsRows = s => {
      const row = (key, label, description, value, type, parse = v => v, extras = {}) => ({ key, label, description, value, type, ...extras, onChange: value => save({ [key]: parse(value) }) });
      return [
        row('autoPlan', 'Plan ahead automatically', 'Plan the next unit\'s lessons and write each unit quiz in the background as you reach them. Uses your model; turn off to start each of these yourself.', s.autoPlan, 'toggle'),
        row('plannerSlot', 'Planning model', 'Which of your model slots plans lessons and writes quizzes.', s.plannerSlot, 'dropdown', v => v, { options: [{ value: 'strong', label: 'Strong slot' }, { value: 'cheap', label: 'Cheap slot' }] }),
        row('warmupItems', 'Review items per lesson warm-up', 'How many due items a lesson opens with, at most. 0 turns the warm-up review off.', s.warmupItems, 'number', Number, { min: 0, max: 12, step: 1 }),
        row('quizLength', 'Questions per unit quiz', undefined, s.quizLength, 'number', Number, { min: 4, max: 30, step: 1 }),
        row('passMark', 'Quiz pass mark (%)', undefined, Math.round(s.passMark * 100), 'number', v => Number(v) / 100, { min: 50, max: 100, step: 5 }),
        row('retention', 'Desired retention (%)', 'How likely you should be to recall an item when it comes back. Higher means more frequent review.', Math.round(s.retention * 100), 'number', v => Number(v) / 100, { min: 70, max: 99, step: 1 }),
        row('dayStart', 'Day starts at (hour)', 'Items become due at this hour.', s.dayStart, 'number', Number, { min: 0, max: 23, step: 1 }),
        row('newPerDay', 'New items per day in the review trainer', 'Applies to items you add or import yourself. Items taught in lessons are never held back.', s.newPerDay, 'number', Number, { min: 0, max: 200, step: 1 }),
      ];
    };
    // Speech: provider, keys (stored in a separate owner-only file, never shown again), voices, test.
    const speechArea = el('div', 'cr-speech-settings'); root.insertBefore(speechArea, error);
    let speechRows, speechScope = lifetime(signal), speechProvider = null;
    const saveSpeech = patch => save({ tts: patch });
    const parseVoices = text => Object.fromEntries(text.split(/[,\n]+/).map(part => part.trim()).filter(Boolean).map(part => {
      const [tag, voice] = part.split('=').map(x => x.trim());
      if (!tag || !voice) throw new Error('Write voices as language=voice pairs, for example ar-SY=ar-SY-LaithNeural, fa=fa-IR-FaridNeural.');
      return [tag, voice];
    }));
    const speechRowsFor = state => {
      const t = state.settings.tts, keys = state.speechKeys ?? {};
      const row = (key, label, description, value, type, parse = v => v, extras = {}) => ({ key: `tts-${key}`, label, description, value, type, ...extras, onChange: value => saveSpeech({ [key]: parse(value) }) });
      return [
        row('provider', 'Speech', 'Reads words and phrases aloud in lessons and reviews. Each phrase is synthesised once and kept on this computer.', t.provider, 'dropdown', v => v, { options: [
          { value: 'off', label: 'Off' }, { value: 'azure', label: `Azure Speech${keys.azure ? '' : ' (needs a key)'}` }, { value: 'openai', label: `OpenAI${keys.openai ? '' : ' (needs a key)'}` },
          { value: 'elevenlabs', label: `ElevenLabs${keys.elevenlabs ? '' : ' (needs a key)'}` }, { value: 'browser', label: 'Built-in voices of this computer' },
        ] }),
        ...(t.provider === 'off' ? [] : [
          row('rate', 'Speaking rate', 'Below 1 is slower than natural speed.', t.rate, 'slider', Number, { min: 0.5, max: 1.5, step: 0.05 }),
          row('autoplay', 'Play automatically in reviews', undefined, t.autoplay, 'toggle'),
        ]),
        ...(t.provider === 'azure' ? [
          row('azureRegion', 'Azure region', 'The region of your Speech resource, for example uksouth or westeurope.', t.azureRegion, 'text', v => v.trim().toLowerCase()),
          row('voices', 'Voices by language', 'Optional language=voice pairs, comma-separated. Languages you leave out use a standard voice (ar-SY, ar-MA, fa, he and others are built in).', Object.entries(t.voices).map(([k, v]) => `${k}=${v}`).join(', '), 'text', parseVoices),
        ] : []),
        ...(t.provider === 'openai' ? [
          row('openaiVoice', 'OpenAI voice', undefined, t.openaiVoice, 'dropdown', v => v, { options: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'].map(v => ({ value: v, label: v })) }),
          row('openaiModel', 'OpenAI speech model', undefined, t.openaiModel, 'text', v => v.trim()),
        ] : []),
        ...(t.provider === 'elevenlabs' ? [
          row('elevenVoiceId', 'ElevenLabs voice ID', 'From the voice\'s page in your ElevenLabs account.', t.elevenVoiceId, 'text', v => v.trim()),
          row('elevenModel', 'ElevenLabs model', undefined, t.elevenModel, 'text', v => v.trim()),
        ] : []),
      ];
    };
    function drawSpeechExtras(state) {
      const t = state.settings.tts, keys = state.speechKeys ?? {};
      if (speechProvider === `${t.provider}:${!!keys[t.provider]}`) return;
      speechProvider = `${t.provider}:${!!keys[t.provider]}`;
      speechScope.abort(); speechScope = lifetime(signal);
      const ss = speechScope.signal;
      speechArea.querySelector('.cr-speech-extras')?.remove();
      if (t.provider === 'off') return;
      const extras = el('div', 'cr-speech-extras'); speechArea.append(extras);
      if (['azure', 'openai', 'elevenlabs'].includes(t.provider)) {
        const keyRow = el('div', 'cr-key-row');
        const input = el('input', 'cr-input'); input.type = 'password'; input.autocomplete = 'off'; input.setAttribute('aria-label', 'API key');
        input.placeholder = keys[t.provider] ? 'A key is saved. Paste a new one to replace it.' : 'Paste your API key';
        keyRow.append(el('span', 'cr-label', keys[t.provider] ? 'API key (saved)' : 'API key'), input); extras.append(keyRow);
        const keyActions = el('div', 'cr-actions'); extras.append(keyActions);
        const store = async key => { try { publish(await ctx.call('tts-save-key', { provider: t.provider, key })); input.value = ''; error.textContent = ''; } catch (cause) { error.textContent = message(cause); } };
        kit.button(keyActions, 'Save key', () => store(input.value), ss);
        if (keys[t.provider]) kit.button(keyActions, 'Remove key', () => store(''), ss, { variant: 'ghost' });
        extras.append(el('p', 'cr-muted', 'The key is kept in a separate file readable only by your user account, and is sent only to this provider.'));
      }
      const test = el('div', 'cr-test-row'); extras.append(el('span', 'cr-label', 'Try it'), test);
      const sample = el('input', 'cr-input'); sample.type = 'text'; sample.value = 'مرحبا، كيفك؟'; sample.dir = 'auto'; sample.setAttribute('aria-label', 'Sample text');
      const tag = el('input', 'cr-input cr-tag'); tag.type = 'text'; tag.value = 'ar-SY'; tag.setAttribute('aria-label', 'Language tag');
      test.append(sample, tag);
      speech.playButton(test, kit, () => ({ text: sample.value, language: tag.value.trim() }), ss, { label: 'Play', showLabel: true });
      if (t.provider === 'azure') {
        const voices = el('div', 'cr-voice-list'); 
        kit.button(test, 'List voices for this language', async () => {
          voices.replaceChildren(el('p', 'cr-muted', 'Loading…'));
          try {
            const all = await ctx.call('tts-voices'), base = tag.value.trim().toLowerCase();
            const matching = all.filter(v => v.locale.toLowerCase() === base || v.locale.toLowerCase().split('-')[0] === base.split('-')[0]);
            voices.replaceChildren(el('p', 'cr-muted', matching.length ? `Voices for ${tag.value.trim()}: add one above as ${tag.value.trim()}=<name>.` : `Azure lists no voices for ${tag.value.trim()}.`));
            for (const v of matching) voices.append(el('code', 'cr-voice', `${v.name} (${v.gender ?? ''} · ${v.locale})`));
          } catch (cause) { voices.replaceChildren(Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); }
        }, ss);
        extras.append(voices);
      }
    }
    observe((state, loadError) => {
      if (signal.aborted) return;
      if (loadError) { error.textContent = loadError; return; }
      if (!rows) {
        rows = kit.widget(ctx.ui.mountSettingsRows(fields, { rows: settingsRows(state.settings) }, { signal }), signal);
        const slot = el('div'); speechArea.prepend(slot);
        speechRows = kit.widget(ctx.ui.mountSettingsRows(slot, { rows: speechRowsFor(state) }, { signal }), signal);
      } else { rows.update({ rows: settingsRows(state.settings) }); speechRows.update({ rows: speechRowsFor(state) }); }
      drawSpeechExtras(state);
    }, signal);
    return () => { scope.abort(); root.remove(); };
  }

  // ── registrations ─────────────────────────────────────────────────────────
  const sessionInfo = context => context?.surface === 'session' ? snapshot?.sessions?.[context.sessionId] : undefined;
  registrations.push(ctx.registerView({ id: 'home', name: 'Courses', mount: mountHome }));
  registrations.push(ctx.registerAction({ id: 'open', name: 'Courses', icon: icons.courses, run: () => ctx.app.openView('home') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  // In a session this plugin started: a way back to the course, and on to the next lesson once this one is complete.
  registrations.push(ctx.registerAction({
    id: 'course', name: 'Course', icon: icons.courses,
    hidden: context => !sessionInfo(context), disabled: context => !sessionInfo(context),
    run: () => ctx.app.openView('home'),
  }));
  registrations.push(ctx.placeAction({ id: 'course-top-bar', actionId: 'course', location: 'top-bar', sessions: ['teaching', 'practice'] }));
  const nextLesson = context => { const info = sessionInfo(context); return info?.type === 'lesson' && info.done && info.next?.type !== 'complete' ? info : undefined; };
  registrations.push(ctx.registerAction({
    id: 'next-lesson', name: 'Next lesson', icon: icons.next,
    hidden: context => !nextLesson(context), disabled: context => !nextLesson(context),
    async run(context) {
      await refresh();
      const info = nextLesson(context);
      if (info?.next.type === 'lesson') await openLesson(info.next.lessonId);
      else ctx.app.openView('home'); // quiz, planning or a new unit: the Courses page shows the step
    },
  }));
  registrations.push(ctx.placeAction({ id: 'next-lesson-top-bar', actionId: 'next-lesson', location: 'top-bar', sessions: ['teaching'] }));
  registrations.push(ctx.registerSettings(mountSettings));
  registrations.push(registerSayBlock(ctx, kit, speech));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && event.topic === 'changed') void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  registrations.push(ctx.onAppEvent(event => { if (event.type === 'chats-changed') void refresh(); }));
  void refresh();
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
