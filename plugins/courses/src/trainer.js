// The review trainer: one card at a time, reveal, self-rate. Local; no model calls.
import { el, lifetime, message, uuid } from './ui.js';
import answerRules from './answers.cjs';

const { typedMatches } = answerRules;
const RATINGS = [[1, 'Again', 'var(--cr-red)'], [2, 'Hard', 'var(--cr-amber)'], [3, 'Good', 'var(--cr-green)'], [4, 'Easy', 'var(--cr-blue)']];
const ratingColors = color => {
  const tint = percent => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  return { variant: 'custom', colors: { background: tint(12), text: color, border: tint(55), hover: { background: tint(20), border: tint(75) }, active: { background: tint(28), border: color }, focusVisible: { border: color, ring: tint(50) } } };
};
const MODE_LABEL = { recall: 'Recall', recognition: 'Read', production: 'Produce', listening: 'Listen' };

/** `practice: true` with a `unitId` runs every item of that unit once, without ratings or schedule changes. */
export function openTrainer({ ctx, kit, speech, courseId, unitId, practice = false, title, signal, onChanged, getSettings }) {
  let handle;
  const close = () => handle?.dispose();
  handle = ctx.ui.openSurface({ title: 'Review', background: 'opaque', onClose: () => { speech.stop(); onChanged?.(); }, content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-trainer'); container.append(root);
    const head = el('div', 'cr-trainer-head'), stage = el('div', 'cr-trainer-stage'), error = el('p', 'cr-error');
    error.setAttribute('role', 'alert');
    const counts = el('span', 'cr-muted');
    head.append(el('span', 'cr-trainer-title', title ? `${practice ? 'Practice' : 'Review'}: ${title}` : 'Review'), counts); root.append(head, stage, error);
    let deck = null, position = 0; // practice only
    let page = lifetime(s), current = null, revealed = false, keys = {};
    const showError = cause => { if (!s.aborted) error.textContent = cause ? message(cause) : ''; };

    function render(state) {
      page.abort(); page = lifetime(s); stage.replaceChildren(); keys = {}; revealed = false; current = state.card;
      const ps = page.signal, c = state.counts;
      counts.textContent = practice ? (deck && state.card ? `${position + 1} of ${deck.length} · practice does not change your review schedule` : '') : state.total ? `${c.learning} learning · ${c.review} due · ${c.new} new` : '';
      if (!state.card) { done(state, ps); return; }
      const card = state.card, box = el('div', 'cr-card'); stage.append(box);
      box.setAttribute('data-plugin-initial-focus', ''); box.tabIndex = -1;
      const tag = el('div', 'cr-card-tag'); tag.append(el('span', '', MODE_LABEL[card.mode]), ...(card.isNew ? [el('span', 'cr-new', 'new')] : [])); box.append(tag);
      const front = el('div', 'cr-card-front'); box.append(front);
      if (card.front.instruction) front.append(el('p', 'cr-muted cr-card-instruction', card.front.instruction));
      let frontAudio = null;
      if (card.front.audio) frontAudio = speech.playButton(front, kit, () => card.front.audio, ps, { label: 'Play', showLabel: true });
      if (card.front.text) {
        if (card.front.large) { const big = el('div', 'cr-card-term', card.front.text); big.dir = 'auto'; if (card.front.language) big.lang = card.front.language; front.append(big); }
        else kit.markdown(front, card.front.text, ps, 'cr-markdown cr-card-prompt');
      }
      let input = null;
      if (card.typed) {
        input = el('input', 'cr-input cr-typed'); input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.dir = 'auto';
        input.setAttribute('aria-label', 'Your answer'); input.placeholder = 'Type it, or say it aloud and reveal';
        front.append(input);
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); reveal(); } }, { signal: ps });
      }
      const back = el('div', 'cr-card-back'); back.hidden = true; box.append(back);
      const controls = el('div', 'cr-actions cr-trainer-controls'); stage.append(controls);
      const revealButton = kit.button(controls, 'Show answer', () => reveal(), ps, { variant: 'default' });
      controls.append(el('span', 'cr-muted cr-hint', input ? 'Enter' : 'Space'));
      const settings = getSettings?.();
      if (frontAudio && settings?.tts?.autoplay !== false) void frontAudio.play();

      function reveal() {
        if (revealed || ps.aborted) return;
        revealed = true; back.hidden = false; revealButton.slot.hidden = true; controls.replaceChildren();
        let suggestion = null;
        if (input) {
          input.readOnly = true;
          if (input.value.trim()) {
            const right = typedMatches(card.typed.accept, input.value);
            suggestion = right ? 3 : 1;
            back.append(el('p', `cr-verdict ${right ? 'cr-right' : 'cr-wrong'}`, right ? '✓ Matches' : '✗ Does not match — compare below'));
          }
        }
        back.append(el('hr', 'cr-card-rule'));
        const answerRow = el('div', 'cr-card-answer'); back.append(answerRow);
        let backAudio = null;
        if (card.back.audio) backAudio = speech.playButton(answerRow, kit, () => card.back.audio, ps);
        kit.markdown(answerRow, card.back.text, ps, 'cr-markdown cr-card-answer-text');
        if (card.back.exampleAudio) { const row = el('div', 'cr-card-example-audio'); back.append(row); speech.playButton(row, kit, () => card.back.exampleAudio, ps, { label: 'Play example', showLabel: true }); }
        if (backAudio && card.mode !== 'listening' && settings?.tts?.autoplay !== false) void backAudio.play();
        if (practice) {
          const nextButton = kit.button(controls, position + 1 < deck.length ? 'Next' : 'Finish', () => advance(), ps, { variant: 'default' });
          controls.append(el('span', 'cr-muted cr-hint', 'Space')); void nextButton;
          keys[' '] = () => advance();
          return;
        }
        for (const [rating, label, color] of RATINGS) {
          const cell = el('span', 'cr-rate'); controls.append(cell);
          kit.button(cell, label, () => rate(rating), ps, { ...ratingColors(color), ...(suggestion === rating ? { title: 'Suggested from your typed answer' } : {}) });
          cell.append(el('span', 'cr-muted cr-hint', `${rating} · ${card.intervals[rating]}`));
          if (suggestion === rating) cell.classList.add('cr-rate-suggested');
          keys[String(rating)] = () => rate(rating);
        }
      }
      function advance() { speech.stop(); position++; render(practiceState()); }
      let rating = false;
      async function rate(value) {
        if (rating || ps.aborted) return;
        rating = true; showError(''); speech.stop();
        try { const next = await ctx.call('rate-card', { itemId: card.itemId, mode: card.mode, rating: value, requestId: uuid(), ...(courseId ? { courseId } : {}) }); if (!s.aborted) render(next); }
        catch (cause) { rating = false; showError(cause); }
      }
      keys[' '] = () => reveal();
      (input ?? box).focus?.();
    }
    const practiceState = () => ({ card: deck[position] ?? null, counts: {}, total: deck.length, statistics: null });
    function done(state, ps) {
      const box = el('div', 'cr-card cr-card-done'); stage.append(box);
      if (practice) {
        box.append(el('p', 'cr-card-term', '✓'), el('p', '', deck.length ? `That was all ${deck.length} items of this unit.` : 'This unit has no review items yet. Lessons add them as you learn.'));
        const row = el('div', 'cr-actions cr-trainer-controls'); stage.append(row);
        if (deck.length) kit.button(row, 'Go again', () => { position = 0; render(practiceState()); }, ps);
        kit.button(row, 'Close', close, ps, { variant: 'default' }).slot.setAttribute('data-plugin-initial-focus', '');
        return;
      }
      const st = state.statistics;
      box.append(el('p', 'cr-card-term', '✓'), el('p', '', st.total ? 'Nothing more to review right now.' : 'There are no review items here yet.'));
      if (state.nextDueAt) box.append(el('p', 'cr-muted', `The next card is ready at ${new Date(state.nextDueAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`));
      if (st.total) box.append(el('p', 'cr-muted', `${st.total} items: ${st.states.review} in review, ${st.states.learning + st.states.relearning} being learned, ${st.states.new} not started.`));
      const row = el('div', 'cr-actions cr-trainer-controls'); stage.append(row);
      const closeButton = kit.button(row, 'Close', close, ps, { variant: 'default' });
      closeButton.slot.setAttribute('data-plugin-initial-focus', '');
    }
    root.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches('input, textarea, select, button') || target.isContentEditable)) return;
      const action = keys[event.key];
      if (action) { event.preventDefault(); action(); }
    }, { signal: s });
    stage.append(el('p', 'cr-muted', 'Loading…'));
    if (practice) ctx.call('unit-practice', { unitId }).then(result => { if (s.aborted) return; deck = result.cards; position = 0; render(practiceState()); }).catch(showError);
    else ctx.call('next-card', courseId ? { courseId } : {}).then(state => { if (!s.aborted) render(state); }).catch(showError);
    return () => { scope.abort(); speech.stop(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}
