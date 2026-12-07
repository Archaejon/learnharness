import { el, lifetime, message, icons, percent, createKit } from './ui.js';
import { openQuiz } from './quiz.js';
import { openTrainer } from './trainer.js';
import { openWords, registerWordsBlock, stageBar } from './words.js';
import { openItems } from './items.js';
import { openUnitReview } from './unit-review.js';
import { openInput } from './reader.js';
import { createSpeech, registerSayBlock } from './speech.js';
import { registerSentenceBlock } from './sentence.js';
import { materialsField } from './materials.js';

/** The three review sittings: what the learner sees them called, what each asks, and the name of its list. */
const SITTINGS = [
  ['vocab', 'Words', 'Single words: recall the word or its meaning, then rate yourself', 'Words'],
  ['cloze', 'Sentences', 'Sentences with one word missing: fill it in and the app marks it. A sentence keeps its own schedule', null],
  ['concepts', 'Concepts', 'Patterns, rules and facts: answer a question that uses the idea, and the app marks it', 'List'],
];

const UNIT_STATUS = {
  mastered: ['Already known', 'var(--muted-foreground, #888)'], unplanned: ['Not planned yet', 'var(--muted-foreground, #888)'],
  planning: ['Planning lessons…', '#d97706'], ready: ['Ready', '#2563eb'], 'in-progress': ['In progress', '#2563eb'],
  quiz: ['Quiz to take', '#d97706'], complete: ['Complete', '#16a34a'],
};
const LESSON_STATUS = { todo: 'Not started', active: 'In progress', done: 'Done', skipped: 'Skipped' };

export function activate(ctx) {
  for (const capability of ['mountMarkdown', 'mountButton', 'mountBadge', 'openDialog', 'openSurface', 'openMenu', 'mountSettingsRows']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(`Courses requires a newer LearnHarness host with ctx.ui.${capability}.`);
  }
  if (typeof ctx.app?.startSession !== 'function') throw new Error('Courses requires a LearnHarness host that lets plugins start sessions (ctx.app.startSession).');
  const kit = createKit(ctx);
  let snapshot = null, refreshing = null, refreshAgain = false;
  const speech = createSpeech(ctx, () => snapshot?.settings);
  const observers = new Set(), registrations = [];
  // Which course the Courses page shows, shared with the sidebar's course list.
  const FOCUS_KEY = 'lh.courses.focused';
  let focusedId = (() => { try { return globalThis.localStorage.getItem(FOCUS_KEY); } catch { return null; } })();
  const setFocused = id => { focusedId = id; try { globalThis.localStorage.setItem(FOCUS_KEY, id); } catch { /* convenience only */ } ctx.refreshActions?.(); };
  // The sidebar asks the Courses page to do something; kept until the page is mounted.
  const pageCommands = new Set(); let pendingCommand = null;
  const sendCommand = command => { if (pageCommands.size) { for (const handle of pageCommands) handle(command); } else pendingCommand = command; };
  const startedAtHome = ctx.app.pathname() === '/'; let landed = false;
  const publish = value => {
    if (!value || ctx.signal.aborted || (snapshot && value.revision < snapshot.revision)) return;
    snapshot = value; ctx.refreshActions?.(); speech.settingsChanged();
    // Courses are the app's main focus: a launch that lands on the host's home goes to the course map instead.
    if (!landed) { landed = true; if (startedAtHome && ctx.app.pathname() === '/' && value.courses.some(c => !c.archived)) ctx.app.openView('home'); }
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

  // ── words: practise a lesson's, a unit's or a course's items; see how well they are known ──
  const trainWords = (within, title, practice = false, after) => openTrainer({ ctx, kit, speech, ...within, practice, title, signal: ctx.signal, getSettings: () => snapshot?.settings, onChanged: () => { void refresh(); after?.(); } });
  const showWords = (scope, title, browse, kinds = 'vocab') => openWords({ ctx, kit, speech, scope, title, kinds, signal: ctx.signal, train: trainWords, browse, onChanged: () => { void refresh(); } });

  // ── starting native sessions ──────────────────────────────────────────────
  /** Create the session, link it to its course record, then open it. */
  async function launch(start, bind) {
    // Course sessions live on the Courses page, not in the sidebar's session list.
    const id = await ctx.app.startSession({ prompt: start.prompt, title: start.title, listed: false, ...(start.kind ? { kind: start.kind } : {}) });
    try { publish(await bind(id)); }
    catch (error) { throw new Error(`${message(error)} An empty session was created but not linked to the course; you can delete it from the sidebar.`); }
    ctx.app.openSession(id);
  }
  async function openIntake(courseId) {
    const opened = await ctx.call('open-intake', { courseId });
    if (opened.chatId) ctx.app.openSession(opened.chatId);
    else await launch(opened.start, chatId => ctx.call('bind-intake', { courseId, chatId }));
  }
  /** The course chat: talk about the course and have it changed. One per course; it is reopened if it exists. */
  async function openCourseChat(courseId) {
    const opened = await ctx.call('open-course-chat', { courseId });
    if (opened.chatId) ctx.app.openSession(opened.chatId);
    else await launch(opened.start, chatId => ctx.call('bind-course-chat', { courseId, chatId }));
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
  async function createCourse(goal, sourceChatId, materials = []) {
    const created = await ctx.call('create-course', { goal, materials, ...(sourceChatId ? { sourceChatId } : {}) });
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
    let showArchived = false, render = lifetime(signal);
    const showError = cause => { if (!signal.aborted) error.textContent = cause ? message(cause) : ''; };
    const guarded = action => async (...args) => { showError(''); try { await action(...args); } catch (cause) { showError(cause); } };

    // Three sittings, each asking something different: words (recall, self-rated), sentences (the missing word, marked
    // by the app) and concepts (a question that uses the idea, marked by the app).
    const reviewAll = { vocab: kit.button(headerActions, 'Words', () => review(null, 'vocab'), signal, { title: 'Single words of every course: recall each one and rate yourself' }), cloze: kit.button(headerActions, 'Sentences', () => review(null, 'cloze'), signal, { title: 'Sentences of every course with one word missing: fill it in and the app marks it' }), concepts: kit.button(headerActions, 'Concepts', () => review(null, 'concepts'), signal, { title: 'Patterns, rules and facts of every course: answer a question that uses each one' }) };
    kit.button(headerActions, 'New vocabulary list', () => newListDialog(), signal);
    kit.button(headerActions, 'New course', () => newCourseDialog(), signal, { variant: 'default', icon: icons.plus });
    const review = (course, kinds) => openTrainer({ ctx, kit, speech, courseId: course?.id ?? null, kinds, title: course?.title ?? null, signal, getSettings: () => snapshot?.settings, onChanged: () => { void refresh(); } });
    const browse = course => openItems({ ctx, kit, speech, course, signal, onChanged: () => { void refresh(); }, review: () => { const v = course.review.vocab; review(course, v.due + v.fresh || !course.review.concepts.total ? 'vocab' : 'concepts'); } });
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
      kit.dialog('New course', signal, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', 'Say what you want to be able to do, and anything about where you are now. A short assessment follows, then a course outline for you to approve.'));
        const goal = kit.field(body, 'What do you want to learn?', '', 'textarea');
        goal.placeholder = 'For example: hold everyday conversations in Damascene Arabic. I finished two units of an app course and can read the script.';
        goal.setAttribute('data-plugin-initial-focus', ''); goal.dir = 'auto';
        const materials = materialsField(body, { kit, signal: ds });
        const source = kit.field(body, 'Build on an earlier session (optional)', '', 'select');
        source.append(Object.assign(el('option', '', 'Start fresh'), { value: '' }));
        ctx.call('list-sessions').then(sessions => {
          if (ds.aborted) return;
          for (const session of sessions) source.append(Object.assign(el('option', '', session.title), { value: session.id }));
        }).catch(() => { /* the course can still start fresh */ });
        body.append(el('p', 'cr-muted', 'Choosing a session lets the course pick up where that session stopped, without re-testing what it already showed.'));
        // With a session chosen, the course can be designed from its record alone.
        const convert = kit.button(actions, 'Convert without assessment', run(async () => {
          if (!source.value) throw new Error('Choose the session to convert first.');
          const result = await ctx.call('convert-session', { sourceChatId: source.value, goal: goal.value, materials: materials.get() });
          publish(result.state); setFocused(result.courseId); focusedCourse = result.courseId; close(); if (snapshot) draw(snapshot);
        }), ds);
        const syncConvert = () => { convert.slot.hidden = !source.value; };
        source.addEventListener('change', syncConvert, { signal: ds }); syncConvert();
        body.append(el('p', 'cr-muted', 'Convert without assessment designs the outline in the background from what the session already shows; the goal above is then optional. It cannot open your course materials while it designs the outline (the lessons still use them), so with materials Start gives the better outline.'));
        kit.button(actions, 'Start', run(async () => {
          if (!goal.value.trim()) throw new Error('Say what you want to learn first.');
          await createCourse(goal.value, source.value || null, materials.get());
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
    function materialsDialog(course) {
      kit.dialog('Course materials', signal, ({ root: body, actions, signal: ds, run, close }) => {
        const materials = materialsField(body, { kit, signal: ds, initial: course.materials ?? [], label: 'Files and folders this course follows',
          hint: 'They stay where they are on this computer. Lessons started from now on are given this list and open the part they need. Lessons already started, and an outline already designed, are not changed: to rework the outline around new materials, use “Change this course…”.' });
        kit.button(actions, 'Save', run(async () => { await mutate('update-course', { courseId: course.id, materials: materials.get() }); close(); }), ds, { variant: 'default' });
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
        kit.button(row, next.failed ? 'Retry planning' : 'Plan next unit', guarded(() => mutate('plan-unit', { unitId: unit.id })), rs, primary);
        if (unit.plan.error) row.append(el('span', 'cr-error', unit.plan.error));
      } else if (next.type === 'planning') {
        row.append(el('span', 'cr-working', `Planning the lessons of “${unit.title}”… ${unit.plan.activity && !['running', 'queued'].includes(unit.plan.activity) ? unit.plan.activity : 'This usually takes a minute or two.'}`));
        kit.button(row, 'Cancel', guarded(() => mutate('cancel-job', { unitId: unit.id, kind: 'plan' })), rs, { variant: 'ghost' });
      } else if (next.type === 'lesson') {
        const lesson = unit.lessons.find(l => l.id === next.lessonId);
        // Short label: the rail is narrow. The lesson's name sits underneath.
        kit.button(row, next.resume ? 'Continue lesson' : 'Start next lesson', guarded(() => openLesson(lesson.id)), rs, primary);
        row.append(el('span', 'cr-muted cr-next-title', `${unit.title} · ${lesson.title}`));
      } else if (next.type === 'quiz') quizControls(row, unit, rs, true);
      else row.append(el('span', 'cr-right', 'Course complete.'));
    }
    function quizControls(row, unit, rs, primary) {
      const q = unit.quiz, emphasis = primary ? { variant: 'default', icon: icons.next } : {};
      const open = () => openQuiz({ ctx, kit, unitId: unit.id, signal, onChanged: () => { void refresh(); }, startLesson: openLesson });
      if (q.status === 'ready') kit.button(row, q.attempts.length ? `Unit quiz (${percent(q.attempts.at(-1).score)}${q.passed ? ', passed' : ''})` : 'Take unit quiz', open, rs, q.passed ? {} : emphasis);
      else if (q.status === 'generating') {
        row.append(el('span', 'cr-working', 'Preparing the unit quiz…'));
        kit.button(row, 'Cancel', guarded(() => mutate('cancel-job', { unitId: unit.id, kind: 'quiz' })), rs, { variant: 'ghost' });
      } else if (unit.lessons.some(l => l.status === 'done')) {
        kit.button(row, q.status === 'failed' ? 'Retry generating quiz' : 'Generate unit quiz', guarded(() => mutate('generate-quiz', { unitId: unit.id })), rs, emphasis);
        if (q.error) row.append(el('span', 'cr-error', q.error));
      }
    }

    // ── the course map: units as tiles on a path, lessons as nodes inside them ──
    const STATE_CLASS = { mastered: 'skip', unplanned: 'locked', planning: 'busy', ready: 'ready', 'in-progress': 'current', quiz: 'current', complete: 'done' };
    let focusedCourse = focusedId;
    let openUnit = null, pickedLesson = null;
    const lessonProgress = new Map(); // session ID → progress of a lesson in progress
    const progressOf = lesson => (lesson.status === 'active' && lesson.chatId ? lessonProgress.get(lesson.chatId) ?? null : null);
    const progressText = p => (p.complete ? 'Finished' : p.total ? `${p.percent}% · ${p.done} of ${p.total} topics done` : p.phase === 'probe' ? 'Warm-up' : 'Planning');
    const focus = id => { focusedCourse = id; openUnit = null; pickedLesson = null; setFocused(id); if (snapshot) draw(snapshot); };
    const onCommand = command => { if (command.focus && command.focus !== focusedCourse) focus(command.focus); if (command.newCourse) newCourseDialog(); };
    pageCommands.add(onCommand); signal.addEventListener('abort', () => pageCommands.delete(onCommand), { once: true });
    if (pendingCommand) { const command = pendingCommand; pendingCommand = null; queueMicrotask(() => { if (!signal.aborted) onCommand(command); }); }
    const courseMenu = (course, anchor, rs) => kit.menu(anchor, [
      { key: 'rename', label: 'Rename…', onSelect: () => renameDialog(course) },
      { key: 'materials', label: (course.materials ?? []).length ? `Course materials (${course.materials.length})…` : 'Add course materials…', onSelect: () => materialsDialog(course) },
      course.status !== 'intake' ? { key: 'items', label: 'Review items…', onSelect: () => browse(course) } : null,
      course.status === 'active' ? { key: 'chat', label: course.courseChatId ? 'Open the course chat' : 'Change this course…', onSelect: guarded(() => openCourseChat(course.id)) } : null,
      course.profile ? { key: 'profile', label: 'View learner profile', onSelect: () => profileDialog(course) } : null,
      course.intakeChatId ? { key: 'intake', label: 'Open the setup session', onSelect: () => ctx.app.openSession(course.intakeChatId) } : null,
      { key: 'archive', label: course.archived ? 'Unarchive' : 'Archive', onSelect: guarded(() => mutate('update-course', { courseId: course.id, archived: !course.archived })) },
      { key: 'delete', label: 'Delete…', onSelect: () => deleteDialog(course) },
    ], rs);
    // "Words (12)", "Sentences (4)", "Concepts (3)": whichever sittings have something waiting.
    const reviewButtons = (row, course, rs, options = {}) => {
      for (const [kinds, label, about] of SITTINGS) {
        const half = course.review[kinds], waiting = half.due + half.fresh;
        if (waiting) kit.button(row, `${label} (${waiting})`, () => review(course, kinds), rs, { ...options, title: about });
      }
    };
    const practiseUnit = (course, unit, kinds) => openTrainer({ ctx, kit, speech, unitId: unit.id, kinds, practice: true, title: unit.title, signal, getSettings: () => snapshot?.settings, onChanged: () => { void refresh(); } });
    const readInput = (course, unit = null, tab = 'texts') => openInput({ ctx, kit, speech, course, unit, tab, signal, onChanged: () => { void refresh(); } });
    const reviewUnit = (course, unit) => openUnitReview({ ctx, kit, speech, course, unit, signal, openLesson: guarded(openLesson), practise: kinds => practiseUnit(course, unit, kinds) });

    function lessonDetail(parent, course, unit, lesson, index, rs) {
      const panel = el('div', 'cr-lesson-panel'); parent.append(panel);
      const head = el('div', 'cr-lesson-head'); panel.append(head);
      head.append(el('span', 'cr-lesson-title', `Lesson ${index + 1}: ${lesson.title}`));
      if (lesson.kind !== 'lesson') kit.badge(head, lesson.kind === 'repair' ? 'Repair' : 'Review', '#d97706', rs);
      const progress = progressOf(lesson);
      head.append(el('span', 'cr-muted', progress ? `${LESSON_STATUS[lesson.status]} · ${progressText(progress)}` : LESSON_STATUS[lesson.status]));
      const controls = el('div', 'cr-row-actions'); head.append(controls);
      if (lesson.status === 'active' && lesson.chatId) kit.button(controls, 'Continue', guarded(() => openLesson(lesson.id)), rs, { variant: 'default' });
      else if (lesson.status === 'done' && lesson.chatId) kit.button(controls, 'Open lesson', guarded(() => openLesson(lesson.id)), rs);
      else if (lesson.status !== 'done') kit.button(controls, lesson.status === 'skipped' ? 'Take anyway' : 'Start', guarded(() => openLesson(lesson.id)), rs, { variant: 'default' });
      kit.button(controls, 'Lesson options', anchor => {
        kit.menu(anchor, [
          lesson.status === 'done' || lesson.status === 'active' ? { key: 'repeat', label: 'Repeat lesson (new session)', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'todo' })) } : null,
          lesson.status === 'todo' || lesson.status === 'active' ? { key: 'skip', label: 'Skip lesson', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'skipped' })) } : null,
          lesson.status === 'skipped' ? { key: 'unskip', label: 'Restore lesson', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'todo' })) } : null,
          lesson.status !== 'done' ? { key: 'done', label: 'Mark as done', onSelect: guarded(() => mutate('set-lesson-status', { lessonId: lesson.id, status: 'done' })) } : null,
        ], rs);
      }, rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      panel.append(el('p', '', lesson.goal));
      const targets = el('ul', 'cr-targets');
      const outcomes = new Map((lesson.outcome?.targets ?? []).map(t => [t.targetId, t]));
      for (const target of lesson.targets) {
        const outcome = outcomes.get(target.id), item = el('li');
        item.append(el('span', '', target.label));
        if (outcome) item.append(el('span', `cr-outcome cr-outcome-${outcome.outcome}`, outcome.outcome));
        if (outcome?.note) item.append(el('span', 'cr-muted cr-target-detail', `Note: ${outcome.note}`));
        targets.append(item);
      }
      panel.append(targets);
      if (lesson.outcome?.summary) panel.append(el('p', 'cr-muted', `Outcome: ${lesson.outcome.summary}`));
      if (lesson.words) {
        const row = el('div', 'cr-next'); panel.append(row);
        row.append(el('span', 'cr-muted', `${lesson.words} word${lesson.words === 1 ? '' : 's'} from this lesson.`));
        kit.button(row, 'Words', () => showWords({ lessonId: lesson.id }, lesson.title), rs);
        kit.button(row, 'Practise', () => trainWords({ lessonId: lesson.id, kinds: 'vocab' }, lesson.title), rs, { variant: 'ghost' });
      }
      if (lesson.concepts) {
        const row = el('div', 'cr-next'); panel.append(row);
        row.append(el('span', 'cr-muted', `${lesson.concepts} concept${lesson.concepts === 1 ? '' : 's'} from this lesson.`));
        kit.button(row, 'Concepts', () => showWords({ lessonId: lesson.id }, lesson.title, undefined, 'concepts'), rs);
        kit.button(row, 'Practise', () => trainWords({ lessonId: lesson.id, kinds: 'concepts' }, lesson.title), rs, { variant: 'ghost' });
      }
      if (!lesson.words && lesson.chatId && (course.subject === 'language' || course.subject === 'text-study')) {
        const row = el('div', 'cr-next'); panel.append(row);
        kit.button(row, 'Collect words from this lesson', () => showWords({ lessonId: lesson.id }, lesson.title), rs, { variant: 'ghost' });
      }
      if (lesson.chatMissing) panel.append(el('p', 'cr-muted', 'The session for this lesson was deleted.'));
    }

    /** One tile on the side of a unit: an icon-sized square with a caption. */
    function sideTile(parent, glyph, caption, hint, action, rs, state = '') {
      const tile = el('button', `cr-node cr-node-tile ${state}`); tile.type = 'button'; tile.title = hint;
      tile.append(el('span', 'cr-node-face', glyph), el('span', 'cr-node-caption', caption));
      tile.addEventListener('click', action, { signal: rs });
      parent.append(tile); return tile;
    }
    function unitTile(parent, course, moduleIndex, unit, unitIndex, rs) {
      const state = STATE_CLASS[unit.status], isNext = course.next.unitId === unit.id;
      const open = openUnit === null ? isNext : openUnit === unit.id;
      const wrap = el('div', `cr-unit-tile cr-state-${state}${open ? ' cr-open' : ''}${isNext ? ' cr-next-unit' : ''}`); parent.append(wrap);
      const head = el('button', 'cr-unit-face'); head.type = 'button'; head.setAttribute('aria-expanded', String(open));
      const done = unit.lessons.filter(l => l.status === 'done' || l.status === 'skipped').length;
      const badge = el('span', 'cr-unit-badge', unit.status === 'complete' ? '✓' : unit.status === 'mastered' ? '–' : `${moduleIndex + 1}.${unitIndex + 1}`);
      if (unit.lessons.length && unit.status !== 'complete') badge.style.setProperty('--cr-progress', `${Math.round((done / unit.lessons.length) * 360)}deg`);
      const text = el('span', 'cr-unit-text');
      text.append(el('span', 'cr-unit-title', unit.title), el('span', 'cr-muted', unit.lessons.length ? `${UNIT_STATUS[unit.status][0]} · ${done}/${unit.lessons.length} lessons` : UNIT_STATUS[unit.status][0]));
      head.append(badge, text);
      head.addEventListener('click', () => { openUnit = open ? '' : unit.id; pickedLesson = null; draw(snapshot); }, { signal: rs });
      wrap.append(head);
      const menuSlot = el('div', 'cr-unit-menu'); wrap.append(menuSlot);
      const started = unit.lessons.some(l => l.status !== 'todo');
      kit.button(menuSlot, 'Unit options', anchor => {
        kit.menu(anchor, [
          !started && !unit.mastered && unit.plan.status !== 'planning' ? { key: 'plan', label: unit.plan.status === 'ready' ? 'Plan lessons again' : 'Plan lessons', onSelect: guarded(() => mutate('plan-unit', { unitId: unit.id })) } : null,
          !started ? { key: 'mastered', label: unit.mastered ? 'Include this unit in the course' : 'I already know this — skip unit', onSelect: guarded(() => mutate('set-unit-mastered', { unitId: unit.id, mastered: !unit.mastered })) } : null,
          unit.quiz.status === 'ready' ? { key: 'requiz', label: 'Write a new quiz', onSelect: guarded(() => mutate('generate-quiz', { unitId: unit.id })) } : null,
          unit.status === 'quiz' ? { key: 'waive', label: 'Skip the quiz for this unit', onSelect: guarded(() => mutate('waive-quiz', { unitId: unit.id, waived: true })) } : null,
          unit.quiz.waived ? { key: 'unwaive', label: 'Bring back the unit quiz', onSelect: guarded(() => mutate('waive-quiz', { unitId: unit.id, waived: false })) } : null,
        ], rs);
      }, rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      if (!open) return;
      const body = el('div', 'cr-unit-open'); wrap.append(body);
      const objectives = el('ul', 'cr-objectives');
      for (const objective of unit.objectives) objectives.append(el('li', '', objective));
      body.append(objectives);
      if (unit.status === 'planning') body.append(el('p', 'cr-working', 'Planning lessons… this usually takes a minute or two.'));
      else if (unit.plan.status === 'failed') { const row = el('div', 'cr-next'); body.append(row); row.append(el('span', 'cr-error', unit.plan.error || 'Lesson planning failed.')); kit.button(row, 'Retry planning', guarded(() => mutate('plan-unit', { unitId: unit.id })), rs); }
      else if (unit.status === 'unplanned') { const row = el('div', 'cr-next'); body.append(row); row.append(el('span', 'cr-muted', 'Lessons are planned when you reach this unit, from how the earlier lessons went.')); if (!unit.mastered) kit.button(row, 'Plan lessons now', guarded(() => mutate('plan-unit', { unitId: unit.id })), rs); }
      const nodes = el('div', 'cr-nodes'); body.append(nodes);
      const picked = unit.lessons.find(l => l.id === pickedLesson) ?? unit.lessons.find(l => l.id === course.next.lessonId) ?? null;
      unit.lessons.forEach((lesson, index) => {
        const node = el('button', `cr-node cr-lesson-node cr-lesson-${lesson.status}${lesson.id === course.next.lessonId ? ' cr-node-next' : ''}${picked?.id === lesson.id ? ' cr-node-picked' : ''}`); node.type = 'button';
        const progress = progressOf(lesson), status = progress ? `${LESSON_STATUS[lesson.status]}, ${progressText(progress)}` : LESSON_STATUS[lesson.status];
        if (progress) { node.classList.add('cr-lesson-progress'); node.style.setProperty('--cr-p', String(progress.percent)); }
        node.title = `${lesson.title} — ${status}`; node.setAttribute('aria-label', `Lesson ${index + 1}: ${lesson.title}, ${status}`);
        node.append(el('span', 'cr-node-face', lesson.status === 'done' ? '✓' : lesson.kind === 'repair' ? '↺' : String(index + 1)));
        node.addEventListener('click', () => { pickedLesson = lesson.id; openUnit = unit.id; draw(snapshot); }, { signal: rs });
        node.addEventListener('dblclick', guarded(() => openLesson(lesson.id)), { signal: rs });
        nodes.append(node);
      });
      // The unit's own tools sit beside its lessons.
      const anyDone = unit.lessons.some(l => l.status === 'done');
      if (unit.items.vocab) sideTile(nodes, 'Aa', 'Words', `Practise this unit's ${unit.items.vocab} words (does not change the review schedule)`, () => practiseUnit(course, unit, 'vocab'), rs, unit.items.vocabDue ? 'cr-node-due' : '');
      if (unit.items.cloze) sideTile(nodes, '▁', 'Sentences', `Practise this unit's ${unit.items.cloze} sentences with one word missing (does not change the review schedule)`, () => practiseUnit(course, unit, 'cloze'), rs);
      if (unit.items.concepts) sideTile(nodes, '◆', 'Concepts', `Practise the ${unit.items.concepts} patterns, rules and facts this unit taught (does not change the review schedule)`, () => practiseUnit(course, unit, 'concepts'), rs, unit.items.conceptsDue ? 'cr-node-due' : '');
      if (course.language || course.subject === 'language' || course.subject === 'text-study') sideTile(nodes, '❝', 'Read', 'Reading practice at your level: texts written for you, open sources, or your own', () => readInput(course, unit), rs, course.input?.working ? 'cr-node-due' : '');
      if (anyDone) sideTile(nodes, '☰', 'Review', 'Everything this unit covered, in one place', () => reviewUnit(course, unit), rs);
      if (unit.status === 'quiz' || unit.status === 'complete' || unit.quiz.status !== 'none') {
        const q = unit.quiz, label = q.status === 'generating' ? 'Writing…' : q.attempts.length ? `Quiz ${percent(q.attempts.at(-1).score)}` : 'Quiz';
        sideTile(nodes, q.passed ? '✓' : '?', label, q.status === 'ready' ? 'Take the unit quiz' : q.status === 'generating' ? 'The quiz is being written' : 'Write the unit quiz', guarded(async () => {
          if (q.status === 'ready') openQuiz({ ctx, kit, unitId: unit.id, signal, onChanged: () => { void refresh(); }, startLesson: openLesson });
          else if (q.status !== 'generating') await mutate('generate-quiz', { unitId: unit.id });
        }), rs, q.passed ? 'cr-lesson-done' : unit.status === 'quiz' ? 'cr-node-next' : '');
        if (q.error) body.append(el('p', 'cr-error', q.error));
      }
      if (anyDone) sideTile(nodes, '✎', 'Examiner', 'A practice session where the AI examines you on this unit', guarded(() => openExam(unit.id)), rs);
      for (const exam of unit.exams) sideTile(nodes, exam.report ? '✓' : '…', 'Exam', exam.report?.summary ?? 'Open this examiner session', () => ctx.app.openSession(exam.chatId), rs, exam.report ? 'cr-lesson-done' : '');
      if (picked) lessonDetail(body, course, unit, picked, unit.lessons.indexOf(picked), rs);
    }

    function courseMap(course, rs) {
      const layout = el('div', 'cr-map'); list.append(layout);
      const rail = el('aside', 'cr-rail'), path = el('div', 'cr-path'); layout.append(rail, path);
      const head = el('div', 'cr-course-head'); rail.append(head);
      head.append(el('h2', 'cr-course-name', course.title));
      const controls = el('div', 'cr-row-actions'); head.append(controls);
      kit.button(controls, 'Course options', anchor => courseMenu(course, anchor, rs), rs, { variant: 'ghost', icon: icons.more, iconOnly: true, size: 'icon-sm' });
      rail.append(el('p', 'cr-goal', course.goal));
      if (course.status === 'intake' && course.design?.status === 'designing') {
        const activity = course.design.activity && !['running', 'queued'].includes(course.design.activity) ? course.design.activity : 'This usually takes a few minutes; you can leave this page.';
        rail.append(el('p', 'cr-working', `Designing this course from “${course.sourceTitle ?? 'your earlier session'}”… ${activity}`)); return;
      }
      if (course.status === 'intake' && course.design?.status === 'failed') {
        rail.append(Object.assign(el('p', 'cr-error', course.design.error || 'Designing the course failed.'), { role: 'alert' }));
        const row = el('div', 'cr-rail-actions'); rail.append(row);
        kit.button(row, 'Try again', guarded(() => mutate('design-course', { courseId: course.id })), rs, { variant: 'default' });
        rail.append(el('p', 'cr-muted', 'Or set it up with a short assessment instead:')); nextStep(rail, course, rs); return;
      }
      if (course.status === 'intake') { rail.append(el('p', 'cr-muted', 'Setting up: finish the short assessment and approve the outline in the setup session.')); nextStep(rail, course, rs); return; }
      if (course.status === 'list') {
        const r = course.review;
        rail.append(el('p', r.due || r.fresh ? 'cr-due' : 'cr-muted', r.total ? `${r.total} items · ${r.due} due · ${r.fresh} new today` : 'No entries yet.'));
        const row = el('div', 'cr-rail-actions'); rail.append(row);
        reviewButtons(row, course, rs, { variant: 'default', icon: icons.next });
        kit.button(row, r.total ? 'Browse and add' : 'Add entries', () => browse(course), rs, r.total ? {} : { variant: 'default' });
        // A list can be read with too: texts coloured by the words it holds.
        kit.button(row, 'Read', () => readInput(course), rs, { title: 'Reading practice: texts with your words marked, tap a word for its meaning' });
        path.append(el('p', 'cr-muted', 'A vocabulary list has no lessons. Review it here, or add its words to a course later.'));
        return;
      }
      const p = course.progress, bar = el('div', 'cr-bar'), fill = el('i');
      fill.style.width = `${p.unitsTotal ? (p.unitsDone / p.unitsTotal) * 100 : 0}%`; bar.append(fill);
      rail.append(bar, el('p', 'cr-muted', `${p.unitsDone} of ${p.unitsTotal} units · ${p.lessonsDone} lesson${p.lessonsDone === 1 ? '' : 's'} done`));
      nextStep(rail, course, rs);
      if (course.status === 'active') {
        const chat = el('div', 'cr-rail-actions'); rail.append(chat);
        kit.button(chat, course.courseChatId ? 'Course chat' : 'Change this course', guarded(() => openCourseChat(course.id)), rs, { variant: 'ghost', title: 'Talk to the course designer: skip or add units, change the pace or style, shift the goal. It edits the course for you.' });
      }
      const daily = el('div', 'cr-daily'); rail.append(daily);
      const r = course.review;
      daily.append(el('span', 'cr-daily-count', String(r.due)), el('span', 'cr-muted', r.total ? `of ${r.total} items due for review` : 'review items so far'));
      // Three sittings, kept apart because each asks something different.
      for (const [kinds, label, about, list] of SITTINGS) {
        const half = r[kinds]; if (!half.total) continue;
        const waiting = half.due + half.fresh, line = el('div', 'cr-review-half'); rail.append(line); line.title = about;
        line.append(el('span', waiting ? 'cr-due' : 'cr-muted', `${label} · ${half.total} · ${waiting ? `${waiting} to review` : 'none due'}`));
        const row = el('div', 'cr-rail-actions'); line.append(row);
        if (waiting) kit.button(row, 'Review', () => review(course, kinds), rs, { title: about });
        if (list) kit.button(row, list, () => showWords({ courseId: course.id }, course.title, () => browse(course), kinds), rs, { variant: 'ghost' });
      }
      if (r.total) stageBar(rail, r.stages);
      if (course.language || course.subject === 'language' || course.subject === 'text-study') {
        const i = course.input ?? { readings: 0, finished: 0, seconds: 0 };
        const reading = el('div', 'cr-rail-actions'); rail.append(reading);
        kit.button(reading, i.readings ? `Reading · ${i.finished}/${i.readings} read · ${Math.round(i.seconds / 60)} min` : 'Reading practice', () => readInput(course), rs, { variant: 'ghost' });
        kit.button(reading, i.videos ? `Videos · ${i.watched}/${i.videos} watched · ${Math.round((i.videoSeconds || 0) / 60)} min` : 'Videos', () => readInput(course, null, 'videos'), rs, { variant: 'ghost' });
      }
      const index = el('nav', 'cr-module-index'); rail.append(index);
      course.modules.forEach((module, moduleIndex) => {
        const section = el('section', 'cr-module'); path.append(section);
        section.append(el('h3', 'cr-module-title', `Module ${moduleIndex + 1} · ${module.title}`));
        if (module.summary) section.append(el('p', 'cr-muted cr-module-summary', module.summary));
        const track = el('div', 'cr-track'); section.append(track);
        module.units.forEach((unit, unitIndex) => unitTile(track, course, moduleIndex, unit, unitIndex, rs));
        const finished = module.units.filter(u => u.status === 'complete' || u.status === 'mastered').length;
        const link = el('button', 'cr-module-link'); link.type = 'button';
        link.append(el('span', '', `${moduleIndex + 1}  ${module.title}`), el('span', 'cr-muted', `${finished}/${module.units.length}`));
        link.addEventListener('click', () => section.scrollIntoView({ behavior: 'smooth', block: 'start' }), { signal: rs });
        index.append(link);
      });
    }

    function draw(state) {
      render.abort(); render = lifetime(signal); list.replaceChildren();
      const rs = render.signal;
      const courses = [...state.courses].filter(c => showArchived || !c.archived).sort((a, b) => b.updatedAt - a.updatedAt);
      archivedButton.slot.hidden = !state.courses.some(c => c.archived);
      for (const [kinds, label] of SITTINGS) {
        const half = state.review[kinds], waiting = half.due + half.fresh;
        reviewAll[kinds].slot.hidden = courses.length < 2 || !half.total; reviewAll[kinds].update({ label: waiting ? `${label} (${waiting})` : label, disabled: !waiting });
      }
      if (!courses.length) {
        const empty = el('div', 'cr-empty');
        empty.append(el('p', '', state.courses.length ? 'All your courses are archived.' : 'No courses yet.'),
          el('p', 'cr-muted', 'A course is a sequence of modules, units and lessons planned from what you already know. Each lesson opens with a short review of earlier material, and each unit ends with a quiz.'));
        list.append(empty); return;
      }
      const current = courses.find(c => c.id === focusedCourse) ?? courses[0];
      if (courses.length > 1) {
        const tabs = el('div', 'cr-tabs'); tabs.setAttribute('role', 'tablist'); list.append(tabs);
        for (const course of courses) {
          const tab = el('button', `cr-tab${course === current ? ' cr-tab-on' : ''}`, course.title); tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(course === current));
          if (course.review.due) tab.append(el('span', 'cr-tab-due', String(course.review.due)));
          tab.addEventListener('click', () => focus(course.id), { signal: rs });
          tabs.append(tab);
        }
      }
      courseMap(current, rs);
    }
    // Lessons in progress show how far they are: asked of the host per session
    // (topics done on the lesson's own map), refreshed whenever the state changes.
    async function loadProgress(state) {
      if (typeof ctx.app.sessionProgress !== 'function') return;
      const active = state.courses.flatMap(c => c.modules ?? []).flatMap(m => m.units).flatMap(u => u.lessons).filter(l => l.status === 'active' && l.chatId);
      let changed = false;
      await Promise.all(active.map(async lesson => {
        try {
          const value = await ctx.app.sessionProgress(lesson.chatId);
          const before = lessonProgress.get(lesson.chatId);
          if (value && (!before || before.done !== value.done || before.total !== value.total || before.complete !== value.complete)) { lessonProgress.set(lesson.chatId, value); changed = true; }
        } catch { /* the map still works without the percentage */ }
      }));
      if (changed && !signal.aborted && snapshot) draw(snapshot);
    }
    observe((state, loadError) => {
      if (signal.aborted) return;
      if (loadError) { showError(loadError); return; }
      draw(state);
      void loadProgress(state);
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
  // The sidebar's main list: one row per course. Older hosts get the single Courses button.
  if (typeof ctx.registerSidebarList === 'function') {
    const homePath = `/plugins/${ctx.manifest.id}/home`;
    const listed = () => [...(snapshot?.courses ?? [])].filter(c => !c.archived).sort((a, b) => b.updatedAt - a.updatedAt);
    const detail = c => {
      const due = c.review.due ? ` · ${c.review.due} to review` : '';
      if (c.status === 'intake') return c.design?.status === 'designing' ? 'Designing the course…' : c.design?.status === 'failed' ? 'Design failed' : 'Setting up';
      if (!c.progress.unitsTotal) return `${c.review.total} item${c.review.total === 1 ? '' : 's'}${due}`;
      return `${c.progress.unitsDone} of ${c.progress.unitsTotal} units · ${c.progress.lessonsDone} lesson${c.progress.lessonsDone === 1 ? '' : 's'} done${due}`;
    };
    registrations.push(ctx.registerSidebarList({
      id: 'courses', title: 'Courses', primary: true, empty: 'No courses yet. Start one with New.',
      action: { label: 'New', run: () => { sendCommand({ newCourse: true }); ctx.app.openView('home'); } },
      items: () => {
        const courses = listed(), path = ctx.app.pathname();
        const sessionId = path.startsWith('/chat/') ? decodeURIComponent(path.slice('/chat/'.length)) : null;
        const current = path === homePath ? (courses.find(c => c.id === focusedId) ?? courses[0])?.id : sessionId ? snapshot?.sessions?.[sessionId]?.courseId : null;
        return courses.map(c => ({ id: c.id, label: c.title, detail: detail(c), ...(c.review.due ? { badge: String(c.review.due) } : {}), active: c.id === current }));
      },
      onSelect: id => { setFocused(id); sendCommand({ focus: id }); ctx.app.openView('home'); },
    }));
  } else registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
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
  registrations.push(registerSentenceBlock(ctx, kit, speech));
  registrations.push(registerWordsBlock(ctx, kit, { train: trainWords, show: showWords }));
  // In a lesson: the words it has taught so far, and a way to practise them.
  const lessonInfo = context => { const info = sessionInfo(context); return info?.type === 'lesson' ? info : undefined; };
  registrations.push(ctx.registerAction({
    id: 'lesson-words', name: 'Words', icon: icons.words,
    hidden: context => !lessonInfo(context), disabled: context => !lessonInfo(context),
    run(context) { const info = lessonInfo(context); if (info) showWords({ lessonId: info.lessonId }); },
  }));
  registrations.push(ctx.placeAction({ id: 'lesson-words-top-bar', actionId: 'lesson-words', location: 'top-bar', sessions: ['teaching'] }));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && event.topic === 'changed') void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  registrations.push(ctx.onAppEvent(event => { if (event.type === 'chats-changed') void refresh(); }));
  void refresh();
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
