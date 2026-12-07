// Everything one unit covered, on one page: objectives, each lesson's goal,
// targets, outcome and the items it added, with audio and a way back into
// the lesson itself.
import { el, lifetime, message, percent } from './ui.js';

export function openUnitReview({ ctx, kit, speech, course, unit, signal, openLesson, practise }) {
  let handle;
  handle = ctx.ui.openSurface({ title: `Unit review: ${unit.title}`, background: 'opaque', onClose: () => speech.stop(), content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-unit-review'); container.append(root);
    root.append(el('p', 'cr-muted', course.title), el('h2', 'cr-quiz-title', unit.title));
    if (unit.summary) root.append(el('p', '', unit.summary));
    const actions = el('div', 'cr-actions'); root.append(actions);
    if (unit.items.vocab) kit.button(actions, `Practise ${unit.items.vocab} word${unit.items.vocab === 1 ? '' : 's'}`, () => { handle?.dispose(); practise('vocab'); }, s, { variant: 'default' });
    if (unit.items.cloze) kit.button(actions, `Practise ${unit.items.cloze} sentence${unit.items.cloze === 1 ? '' : 's'}`, () => { handle?.dispose(); practise('cloze'); }, s);
    if (unit.items.concepts) kit.button(actions, `Practise ${unit.items.concepts} concept${unit.items.concepts === 1 ? '' : 's'}`, () => { handle?.dispose(); practise('concepts'); }, s, unit.items.vocab ? {} : { variant: 'default' });
    root.append(el('h3', 'cr-subheading', 'What this unit is for'));
    const objectives = el('ul', 'cr-targets'); for (const objective of unit.objectives) objectives.append(el('li', '', objective)); root.append(objectives);
    const attempt = unit.quiz.attempts.at(-1);
    if (attempt) root.append(el('p', attempt.passed ? 'cr-right' : 'cr-wrong', `Unit quiz: ${percent(attempt.score)} ${attempt.passed ? '(passed)' : '(not passed yet)'}`));
    const lessons = el('div', 'cr-review-lessons'); root.append(lessons);
    const fill = items => {
      const byLesson = new Map();
      for (const item of items) { const list = byLesson.get(item.lessonId) ?? []; list.push(item); byLesson.set(item.lessonId, list); }
      unit.lessons.forEach((lesson, index) => {
        const section = el('section', 'cr-review-lesson'); lessons.append(section);
        const head = el('div', 'cr-lesson-head'); section.append(head);
        head.append(el('h3', 'cr-review-lesson-title', `${index + 1}. ${lesson.title}`));
        const controls = el('div', 'cr-row-actions'); head.append(controls);
        if (lesson.chatId) kit.button(controls, 'Open lesson', () => { handle?.dispose(); openLesson(lesson.id); }, s, { variant: 'ghost' });
        section.append(el('p', 'cr-muted', lesson.goal));
        if (!lesson.outcome) { section.append(el('p', 'cr-muted', lesson.status === 'skipped' ? 'Skipped.' : 'Not taken yet.')); return; }
        const outcomes = new Map(lesson.outcome.targets.map(t => [t.targetId, t]));
        const targets = el('ul', 'cr-targets');
        for (const target of lesson.targets) {
          const outcome = outcomes.get(target.id), row = el('li'); row.append(el('span', '', target.label));
          if (outcome) row.append(el('span', `cr-outcome cr-outcome-${outcome.outcome}`, outcome.outcome));
          if (target.detail) row.append(el('span', 'cr-muted cr-target-detail', target.detail));
          targets.append(row);
        }
        section.append(targets);
        if (lesson.outcome.summary) kit.markdown(section, lesson.outcome.summary, s);
        const own = byLesson.get(lesson.id) ?? [];
        if (!own.length) return;
        const table = el('div', 'cr-review-items'); section.append(table);
        for (const item of own) {
          const row = el('div', 'cr-review-row-item'); table.append(row);
          const f = item.fields ?? {};
          if (item.kind === 'vocab' && f.term) {
            if (speech.enabled()) speech.playButton(row, kit, () => ({ text: f.term, language: f.language }), s);
            const term = el('span', 'cr-review-term', f.term); term.dir = 'auto';
            row.append(term, el('span', 'cr-muted', [f.reading, f.meaning ?? item.prompt].filter(Boolean).join(' · ')));
          } else {
            const pair = el('div', 'cr-review-pair'); row.append(pair);
            kit.markdown(pair, item.prompt, s); kit.markdown(pair, item.answer, s, 'cr-markdown cr-muted');
          }
        }
      });
    };
    ctx.call('list-items', { courseId: course.id, unitId: unit.id }).then(items => { if (!s.aborted) fill(items); })
      .catch(cause => { if (!s.aborted) root.append(Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); });
    return () => { scope.abort(); speech.stop(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}
