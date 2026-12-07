// The front of a cloze card: a sentence with one word missing, answered by choosing or typing.
import { el } from './ui.js';
import answerRules from './answers.cjs';

const { typedMatches } = answerRules;
const PREF = 'lh.courses.cloze.type';
const prefersTyping = () => { try { return globalThis.localStorage?.getItem(PREF) === '1'; } catch { return false; } };
const remember = typing => { try { globalThis.localStorage?.setItem(PREF, typing ? '1' : '0'); } catch { /* private mode: the choice lasts for this card */ } };

/** Draws into `front`. `answered()` is called once the learner picks a choice; typing is checked on reveal.
 * Returns `finish()` → { right, given } (given is null when nothing was answered), plus the keys and input in use. */
export function mountCloze(front, card, { kit, speech, ps, answered }) {
  const c = card.cloze, keys = {};
  const wrap = el('div', 'cr-cloze'); front.append(wrap);
  const line = el('p', 'cr-cloze-sentence'); line.dir = 'auto'; if (c.language) line.lang = c.language;
  const gap = el('span', 'cr-cloze-gap', '   '), gapName = el('span', 'cr-sr', ' (missing word) ');
  line.append(c.before, gap, gapName, c.after); wrap.append(line);
  if (c.reading) wrap.append(el('p', 'cr-muted cr-cloze-reading', c.reading));
  if (c.meaning) wrap.append(el('p', 'cr-cloze-meaning', c.meaning));
  const tools = el('div', 'cr-cloze-tools'); wrap.append(tools);
  const hint = el('p', 'cr-muted cr-cloze-hint'); hint.hidden = true; hint.setAttribute('aria-live', 'polite');
  if (c.hint) kit.button(tools, 'Hint', () => { hint.hidden = false; hint.textContent = `The missing word means: ${c.hint}`; }, ps, { variant: 'ghost', title: 'Show what the missing word means' });
  if (c.audio) speech.playButton(tools, kit, () => c.audio, ps, { label: 'Listen', showLabel: true });
  const body = el('div', 'cr-cloze-answer'); wrap.append(hint, body);
  let typing = !c.options.length || prefersTyping(), picked = null, input = null, done = false;
  const buttons = []; let modeChanged = () => {};
  function draw() {
    body.replaceChildren(); buttons.length = 0; input = null;
    for (const key of ['1', '2', '3', '4']) delete keys[key];
    if (typing) {
      input = el('input', 'cr-input cr-typed'); input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.dir = 'auto';
      input.setAttribute('aria-label', 'The missing word'); input.placeholder = 'Type the missing word';
      input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); answered(); } }, { signal: ps });
      body.append(input);
    } else {
      const list = el('div', 'cr-cloze-options'); body.append(list);
      c.options.forEach((option, index) => {
        const b = el('button', 'cr-option cr-cloze-option'); b.type = 'button';
        const term = el('span', 'cr-cloze-option-term', option.term); term.dir = 'auto'; if (c.language) term.lang = c.language;
        b.append(el('span', 'cr-muted cr-hint', String(index + 1)), term, ...(option.reading ? [el('span', 'cr-muted', option.reading)] : []));
        const choose = () => { if (done) return; picked = option; answered(); };
        b.addEventListener('click', choose, { signal: ps }); keys[String(index + 1)] = choose;
        buttons.push([b, option]); list.append(b);
      });
    }
    if (c.options.length) {
      const swap = el('button', 'cr-link cr-cloze-swap', typing ? 'Show choices instead' : 'Type it instead'); swap.type = 'button';
      swap.addEventListener('click', () => { if (done) return; typing = !typing; remember(typing); draw(); modeChanged(); (input ?? wrap.closest('.cr-card'))?.focus(); }, { signal: ps });
      body.append(swap);
    }
  }
  draw();
  return {
    keys,
    get input() { return input; },
    /** Called when the learner switches between choosing and typing. */
    onMode(listener) { modeChanged = listener; },
    finish() {
      done = true;
      for (const key of ['1', '2', '3', '4']) delete keys[key];
      const given = typing ? (input?.value.trim() || null) : picked?.term ?? null;
      const right = given !== null && typedMatches(card.typed.accept, given);
      if (input) input.readOnly = true;
      for (const [b, option] of buttons) { b.disabled = true; if (typedMatches(card.typed.accept, option.term)) b.classList.add('cr-right'); else if (option === picked) b.classList.add('cr-wrong'); }
      body.querySelector('.cr-cloze-swap')?.remove();
      gapName.remove(); gap.textContent = c.answer.term; gap.classList.add('cr-cloze-filled', given === null ? 'cr-cloze-shown' : right ? 'cr-right' : 'cr-wrong');
      return { right, given };
    },
  };
}
