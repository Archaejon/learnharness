// The front of a concept card: a question that uses the idea, answered by choosing or typing. The app marks it.
import { el } from './ui.js';
import answerRules from './answers.cjs';

const { answerMatches } = answerRules;

/** Draws into `front`. `answered()` is called once the learner has chosen or pressed Enter.
 * Returns `finish()` → { right, given } (given is null when nothing was answered), plus the keys and input in use. */
export function mountApply(front, card, { kit, ps, answered }) {
  const a = card.apply, keys = {};
  const wrap = el('div', 'cr-apply'); front.append(wrap);
  kit.markdown(wrap, a.question, ps, 'cr-markdown cr-apply-question');
  const body = el('div', 'cr-apply-answer'); wrap.append(body);
  let picked = null, input = null, done = false;
  const buttons = [];
  if (a.type === 'choice') {
    const list = el('div', 'cr-cloze-options cr-apply-options'); body.append(list);
    a.options.forEach((option, index) => {
      const b = el('button', 'cr-option cr-cloze-option cr-apply-option'); b.type = 'button';
      const text = el('span', 'cr-apply-option-text'); b.append(el('span', 'cr-muted cr-hint', String(index + 1)), text);
      kit.markdown(text, option.text, ps, 'cr-markdown cr-apply-option-markdown');
      const choose = () => { if (done) return; picked = option; answered(); };
      b.addEventListener('click', choose, { signal: ps }); keys[String(index + 1)] = choose;
      buttons.push([b, option]); list.append(b);
    });
  } else {
    input = el('input', 'cr-input cr-typed'); input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.dir = 'auto';
    input.setAttribute('aria-label', 'Your answer'); input.placeholder = 'Type the answer';
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing && input.value.trim()) { event.preventDefault(); event.stopPropagation(); answered(); } }, { signal: ps });
    body.append(input);
  }
  return {
    keys, input,
    finish() {
      done = true;
      for (const key of Object.keys(keys)) delete keys[key];
      const given = a.type === 'choice' ? picked?.text ?? null : (input.value.trim() || null);
      const right = given !== null && (a.type === 'choice' ? picked.right === true : answerMatches(a.accept, given));
      if (input) { input.readOnly = true; input.classList.add(given === null ? 'cr-cloze-shown' : right ? 'cr-right' : 'cr-wrong'); }
      for (const [b, option] of buttons) { b.disabled = true; if (option.right) b.classList.add('cr-right'); else if (option === picked) b.classList.add('cr-wrong'); }
      return { right, given, answer: a.type === 'choice' ? a.options.find(o => o.right)?.text ?? '' : a.accept[0] };
    },
  };
}
