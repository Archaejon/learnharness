// The fixed, scored unit quiz: one question per page, feedback after each answer,
// a score at the end. Grading happens in the backend; this screen only previews
// right/wrong using the same matcher. No model calls are made here.
import { el, lifetime, message, uuid, percent } from './ui.js';
import answerRules from './answers.cjs';

const { typedMatches } = answerRules;
const shuffled = items => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
};
const dateText = at => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const mark = score => score >= 1 ? '✓' : score > 0 ? '½' : '✗';
const markClass = score => score >= 1 ? 'cr-right' : score > 0 ? 'cr-partial' : 'cr-wrong';

export function openQuiz({ ctx, kit, unitId, signal, onChanged, startLesson }) {
  let handle;
  const close = () => handle?.dispose();
  handle = ctx.ui.openSurface({ title: 'Unit quiz', background: 'opaque', content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-quiz'); container.append(root);
    let page = lifetime(s);
    const fresh = () => { page.abort(); page = lifetime(s); root.replaceChildren(); return page.signal; };
    const fail = cause => { const ps = fresh(); root.append(el('h2', 'cr-quiz-title', 'Unit quiz'), Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); const row = el('div', 'cr-actions'); root.append(row); kit.button(row, 'Close', close, ps); };

    function intro(quiz) {
      const ps = fresh();
      root.append(el('p', 'cr-muted', quiz.courseTitle), el('h2', 'cr-quiz-title', `Unit quiz: ${quiz.unitTitle}`));
      root.append(el('p', '', `${quiz.questions.length} questions · pass mark ${percent(quiz.passMark)}. You see whether each answer was right as you go. Open questions show a model answer for you to mark your own against.`));
      const row = el('div', 'cr-actions'); root.append(row);
      const start = kit.button(row, quiz.attempts.length ? 'Retake quiz' : 'Start quiz', () => run(quiz), ps, { variant: 'default' });
      start.slot.setAttribute('data-plugin-initial-focus', '');
      if (quiz.attempts.length) {
        kit.button(row, 'Review last attempt', () => result(quiz, quiz.attempts.at(-1), null), ps);
        const list = el('ul', 'cr-attempts');
        for (const a of [...quiz.attempts].reverse()) list.append(el('li', a.passed ? 'cr-right' : 'cr-wrong', `${dateText(a.at)} — ${percent(a.score)} ${a.passed ? '(passed)' : '(not passed)'}`));
        root.append(el('h3', 'cr-subheading', 'Earlier attempts'), list);
      }
      kit.button(row, 'Close', close, ps, { variant: 'ghost' });
    }

    function run(quiz) {
      const given = {};
      const order = quiz.questions;
      let index = 0;
      const show = () => {
        const ps = fresh(), q = order[index];
        const head = el('div', 'cr-quiz-head');
        const bar = el('div', 'cr-bar'), fill = el('i'); fill.style.width = `${(index / order.length) * 100}%`; bar.append(fill);
        head.append(el('span', 'cr-muted', `Question ${index + 1} of ${order.length}`), bar); root.append(head);
        const card = el('div', 'cr-quiz-card'); root.append(card);
        kit.markdown(card, q.prompt, ps, 'cr-markdown cr-quiz-prompt');
        const body = el('div', 'cr-quiz-body'), feedback = el('div', 'cr-quiz-feedback'); card.append(body, feedback);
        const footer = el('div', 'cr-actions cr-quiz-footer'); root.append(footer);
        const last = index === order.length - 1;
        const next = kit.button(footer, last ? 'Finish quiz' : 'Next question', async () => {
          if (!last) { index++; show(); return; }
          try { finish(quiz, given); } catch (cause) { fail(cause); }
        }, ps, { variant: 'default', disabled: true });
        const answered = (score, lines) => {
          feedback.replaceChildren();
          const verdict = el('p', `cr-verdict ${markClass(score)}`, score >= 1 ? '✓ Right' : score > 0 ? '½ Partly right' : '✗ Not right');
          feedback.append(verdict);
          for (const line of lines) feedback.append(line);
          const why = el('div', 'cr-explanation'); feedback.append(why);
          kit.markdown(why, q.explanation, ps);
          next.update({ disabled: false });
        };
        if (q.type === 'choice') {
          const options = shuffled(q.options.map((text, original) => ({ text, original })));
          const buttons = options.map((option, shown) => {
            const b = el('button', 'cr-option'); b.type = 'button';
            b.append(el('span', 'cr-option-key', String(shown + 1)));
            kit.markdown(b, option.text, ps, 'cr-markdown cr-option-text');
            b.addEventListener('click', () => choose(shown), { signal: ps });
            body.append(b); return b;
          });
          const choose = shown => {
            if (given[q.id]) return;
            const picked = options[shown];
            given[q.id] = { choice: picked.original };
            buttons.forEach((b, i) => { b.disabled = true; if (options[i].original === q.correct) b.classList.add('cr-right'); else if (i === shown) b.classList.add('cr-wrong'); });
            answered(picked.original === q.correct ? 1 : 0, []);
          };
          body.dataset.choices = String(options.length);
          card.tabIndex = -1; card.focus();
          body.addEventListener('cr-pick', event => choose(event.detail), { signal: ps });
        } else if (q.type === 'typed') {
          const input = el('input', 'cr-input cr-typed'); input.type = 'text'; input.setAttribute('aria-label', 'Your answer'); input.autocomplete = 'off'; input.spellcheck = false; input.dir = 'auto';
          input.setAttribute('data-plugin-initial-focus', '');
          const row = el('div', 'cr-typed-row'); row.append(input); body.append(row);
          const check = kit.button(row, 'Check', () => submit(), ps);
          const submit = () => {
            if (given[q.id] || !input.value.trim()) return;
            const matched = typedMatches(q.accept, input.value);
            given[q.id] = { text: input.value };
            input.readOnly = true; check.update({ disabled: true });
            const lines = [el('p', 'cr-accepted', `Accepted: ${q.accept.join('  ·  ')}`)];
            if (!matched) {
              const label = el('label', 'cr-check'), box = el('input'); box.type = 'checkbox';
              box.addEventListener('change', () => { given[q.id] = { text: input.value, ...(box.checked ? { override: true } : {}) }; verdictFor(box.checked); }, { signal: ps });
              label.append(box, el('span', '', 'My answer means the same — count it as right'));
              lines.push(label);
            }
            answered(matched ? 1 : 0, lines);
          };
          const verdictFor = overridden => { const v = feedback.querySelector('.cr-verdict'); if (v) { v.className = `cr-verdict ${overridden ? 'cr-right' : 'cr-wrong'}`; v.textContent = overridden ? '✓ Counted as right' : '✗ Not right'; } };
          input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); submit(); } }, { signal: ps });
          input.focus(); // the surface's initial-focus marker only applies when it first opens
        } else {
          const area = el('textarea', 'cr-input cr-open'); area.setAttribute('aria-label', 'Your answer'); area.placeholder = 'Write your answer, or answer aloud, then compare.'; area.dir = 'auto';
          area.setAttribute('data-plugin-initial-focus', '');
          body.append(area); area.focus();
          const row = el('div', 'cr-actions'); body.append(row);
          const reveal = kit.button(row, 'Show model answer', () => {
            reveal.update({ disabled: true }); area.readOnly = true;
            const model = el('div', 'cr-model'); model.append(el('h3', 'cr-subheading', 'Model answer')); feedback.append(model);
            kit.markdown(model, q.modelAnswer, ps);
            const why = el('div', 'cr-explanation'); feedback.append(why); kit.markdown(why, q.explanation, ps);
            const marks = el('div', 'cr-actions cr-self'); feedback.append(el('p', 'cr-muted', 'How does your answer compare?'), marks);
            const chosen = el('p', 'cr-verdict'); feedback.append(chosen);
            for (const [self, label, score] of [['missed', 'Missed it', 0], ['partial', 'Partly right', 0.5], ['correct', 'Got it', 1]]) {
              kit.button(marks, label, () => {
                given[q.id] = { ...(area.value.trim() ? { text: area.value } : {}), self };
                chosen.className = `cr-verdict ${markClass(score)}`; chosen.textContent = `${mark(score)} Marked: ${label.toLowerCase()}`;
                next.update({ disabled: false });
              }, ps);
            }
          }, ps);
        }
      };
      show();
    }

    async function finish(quiz, given) {
      const ps = fresh();
      root.append(el('p', 'cr-muted', 'Saving your result…'));
      try {
        const outcome = await ctx.call('submit-quiz', { unitId, requestId: uuid(), answers: given });
        if (ps.aborted) return;
        onChanged?.();
        const updated = await ctx.call('get-quiz', { unitId });
        if (ps.aborted) return;
        result(updated, outcome.attempt, outcome.reviewLesson);
      } catch (cause) { if (!ps.aborted) fail(cause); }
    }

    function result(quiz, attempt, reviewLesson) {
      const ps = fresh();
      root.append(el('p', 'cr-muted', quiz.courseTitle), el('h2', 'cr-quiz-title', `Unit quiz: ${quiz.unitTitle}`));
      const score = el('div', `cr-score ${attempt.passed ? 'cr-right' : 'cr-wrong'}`);
      score.append(el('span', 'cr-score-number', percent(attempt.score)), el('span', 'cr-score-label', attempt.passed ? 'Passed' : `Not passed — the pass mark is ${percent(attempt.passMark ?? quiz.passMark)}`));
      root.append(score, el('p', 'cr-muted', dateText(attempt.at)));
      const row = el('div', 'cr-actions'); root.append(row);
      if (reviewLesson && startLesson) {
        root.insertBefore(el('p', '', `A review lesson has been added to this unit: “${reviewLesson.title}”. Take it, then retake the quiz.`), row);
        kit.button(row, 'Start review lesson', async () => { close(); await startLesson(reviewLesson.id); }, ps, { variant: 'default' });
      }
      kit.button(row, 'Retake quiz', () => run(quiz), ps, reviewLesson ? {} : attempt.passed ? {} : { variant: 'default' });
      kit.button(row, 'Close', close, ps, { variant: 'ghost' });
      const list = el('ol', 'cr-review');
      for (const r of attempt.results) {
        const q = quiz.questions.find(x => x.id === r.questionId);
        if (!q) continue; // the quiz was regenerated since this attempt
        const item = el('li', 'cr-review-item');
        const head = el('div', 'cr-review-head'); head.append(el('span', `cr-mark ${markClass(r.score)}`, mark(r.score)));
        kit.markdown(head, q.prompt, ps);
        item.append(head);
        const yours = q.type === 'choice' ? q.options[r.choice] : r.text;
        if (yours) { const line = el('div', 'cr-review-line'); line.append(el('span', 'cr-label', r.override ? 'Your answer (counted as right)' : 'Your answer')); kit.markdown(line, yours, ps); item.append(line); }
        const right = q.type === 'choice' ? q.options[q.correct] : q.type === 'typed' ? q.accept.join('  ·  ') : q.modelAnswer;
        if (r.score < 1 || q.type === 'open') { const line = el('div', 'cr-review-line'); line.append(el('span', 'cr-label', q.type === 'open' ? 'Model answer' : 'Right answer')); kit.markdown(line, right, ps); item.append(line); }
        const why = el('div', 'cr-review-line cr-explanation'); kit.markdown(why, q.explanation, ps); item.append(why);
        list.append(item);
      }
      if (list.children.length) root.append(el('h3', 'cr-subheading', 'Your answers'), list);
      else root.append(el('p', 'cr-muted', 'This attempt was made on an earlier version of the quiz, so its answers cannot be shown.'));
    }

    // Number keys pick an option on a multiple-choice page.
    root.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
      const body = root.querySelector('.cr-quiz-body');
      if (/^[1-9]$/.test(event.key) && body?.dataset.choices && Number(event.key) <= Number(body.dataset.choices)) {
        event.preventDefault(); body.dispatchEvent(new CustomEvent('cr-pick', { detail: Number(event.key) - 1 }));
      }
    }, { signal: s });
    root.append(el('p', 'cr-muted', 'Loading quiz…'));
    ctx.call('get-quiz', { unitId }).then(quiz => {
      if (s.aborted) return;
      if (quiz.status !== 'ready' || !quiz.questions.length) throw new Error('This quiz is not ready yet.');
      intro(quiz);
    }).catch(cause => { if (!s.aborted) fail(cause); });
    return () => { scope.abort(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}
