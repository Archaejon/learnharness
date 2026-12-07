// The review trainer: one card at a time. Words are revealed and self-rated; sentences and concept questions are
// answered and marked by the app. Local; no model calls.
import { el, lifetime, message, uuid, whenText, STAGE_LABEL } from './ui.js';
import answerRules from './answers.cjs';
import { mountSentence } from './sentence.js';
import { mountCloze } from './cloze.js';
import { mountApply } from './apply.js';

/** "speaking to a man, said by a woman" as one chip per part. */
export function formChips(parent, form, className = 'cr-card-form-chip') {
  for (const part of String(form ?? '').split(/[,;]/).map(p => p.trim()).filter(Boolean)) parent.append(el('span', className, part), ' ');
}

const { typedMatches } = answerRules;
const RATINGS = [[1, 'Again', 'var(--cr-red)'], [2, 'Hard', 'var(--cr-amber)'], [3, 'Good', 'var(--cr-green)'], [4, 'Easy', 'var(--cr-blue)']];
const ratingColors = color => {
  const tint = percent => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  return { variant: 'custom', colors: { background: tint(12), text: color, border: tint(55), hover: { background: tint(20), border: tint(75) }, active: { background: tint(28), border: color }, focusVisible: { border: color, ring: tint(50) } } };
};
const MODE_LABEL = { recall: 'Recall', recognition: 'Read', production: 'Produce', listening: 'Listen', cloze: 'Missing word', apply: 'Use it' };

/** `practice: true` runs every item of the unit, lesson or course once, without ratings or schedule changes.
 * Otherwise ratings move the spaced-review schedule, and the learner is told when each card comes back. */
/** `kinds` picks the sitting: 'vocab' (single words, self-rated), 'cloze' (sentences with one word missing, marked by
 * the app) or 'concepts' (a question that uses the idea, marked by the app). */
export function openTrainer({ ctx, kit, speech, courseId, unitId, lessonId, kinds, cloze = false, practice = false, title, signal, onChanged, getSettings }) {
  const gaps = cloze || kinds === 'cloze'; if (gaps) kinds = undefined;
  const what = gaps ? 'Sentences' : kinds === 'vocab' ? 'Words' : kinds === 'concepts' ? 'Concepts' : null;
  const name = what ? `${what} ${practice ? 'practice' : 'review'}` : practice ? 'Practice' : 'Review';
  let handle;
  const close = () => handle?.dispose();
  handle = ctx.ui.openSurface({ title: name, background: 'opaque', onClose: () => { speech.stop(); onChanged?.(); }, content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-trainer'); container.append(root);
    const head = el('div', 'cr-trainer-head'), stage = el('div', 'cr-trainer-stage'), error = el('p', 'cr-error'), feedback = el('p', 'cr-muted cr-trainer-feedback');
    feedback.setAttribute('aria-live', 'polite');
    const within = { ...(lessonId ? { lessonId } : courseId ? { courseId } : {}), ...(gaps ? { cloze: true } : kinds ? { kinds } : {}) };
    const round = []; // what each rating of this sitting did to its card
    error.setAttribute('role', 'alert');
    const counts = el('span', 'cr-muted');
    head.append(el('span', 'cr-trainer-title', title ? `${name}: ${title}` : name), counts); root.append(head, feedback, stage, error);
    let deck = null, position = 0; // practice only
    let page = lifetime(s), current = null, revealed = false, keys = {};
    const showError = cause => { if (!s.aborted) error.textContent = cause ? message(cause) : ''; };

    function render(state, { quiet = false } = {}) {
      page.abort(); page = lifetime(s); stage.replaceChildren(); keys = {}; revealed = false; current = state.card;
      const ps = page.signal, c = state.counts;
      counts.textContent = practice ? (deck && state.card ? `${position + 1} of ${deck.length} · practice does not change your review schedule` : '') : state.total ? `${c.learning} learning · ${c.review} due · ${c.new} new` : '';
      if (!state.card) { done(state, ps); return; }
      // Words without a grammar tag are being labelled in the background: say so, and pick the label up
      // for this card when it arrives, unless the learner has already started answering.
      if (state.tagging) {
        stage.append(el('p', 'cr-muted cr-trainer-tagging', 'Adding grammar tags (who, gender, number) to your words. Cards show them as soon as they are ready.'));
        // Only the same card with new text is swapped in, and only while nothing has been typed or opened.
        const idle = () => !ps.aborted && !revealed && state.card.mode !== 'cloze' && !stage.querySelector('input.cr-typed')?.value && !stage.querySelector('.cr-ask-open');
        const shown = card => JSON.stringify([card.front, card.back?.text, card.sentence]);
        setTimeout(() => { if (!idle()) return; ctx.call('next-card', within).then(next => { if (idle() && next.card?.itemId === state.card.itemId && next.card.mode === state.card.mode && shown(next.card) !== shown(state.card)) render(next, { quiet: true }); }).catch(() => {}); }, 4000);
      }
      // Concepts are asked as questions; those are written once, in the background, the first time they are needed.
      if (state.questions?.writing) {
        stage.append(el('p', 'cr-muted cr-trainer-tagging', 'Writing practice questions for your concepts. Until they are ready, a concept is shown as a plain card to rate yourself.'));
        // Swap the question in when it arrives, unless the learner has already turned the card over.
        const waitingCard = state.card, idle = () => !ps.aborted && !revealed && !stage.querySelector('.cr-ask-open');
        const look = (left) => setTimeout(() => { if (!idle()) return; ctx.call('next-card', within).then(next => {
          if (!idle()) return;
          if (next.card?.itemId === waitingCard.itemId && next.card.mode === 'apply') render(next, { quiet: true });
          else if (!next.questions?.writing) render(next, { quiet: true });
          else if (left > 1) look(left - 1);
        }).catch(() => {}); }, 5000);
        if (state.card.mode === 'recall') look(36);
      }
      else if (state.questions?.error && state.card.mode === 'recall') stage.append(el('p', 'cr-muted cr-trainer-tagging', `${state.questions.error} Concepts without questions are shown as plain cards; this is tried again within the hour.`));
      const card = state.card, box = el('div', 'cr-card'); stage.append(box);
      box.setAttribute('data-plugin-initial-focus', ''); box.tabIndex = -1;
      const tag = el('div', 'cr-card-tag'); tag.append(el('span', '', MODE_LABEL[card.mode]), ...(card.isNew ? [el('span', 'cr-new', 'new')] : [])); box.append(tag);
      const front = el('div', 'cr-card-front'); box.append(front);
      if (card.front.instruction) front.append(el('p', 'cr-muted cr-card-instruction', card.front.instruction));
      let frontAudio = null;
      if (card.front.audio) frontAudio = speech.playButton(front, kit, () => card.front.audio, ps, { label: 'Play', showLabel: true });
      const draw = (parent, only) => mountSentence(kit, speech, parent, { meta: card.sentence.meta, source: card.sentence.source, signal: ps, only });
      if (card.sentence && card.front.text) { const holder = el('div', 'cr-card-sentence'); front.append(holder); draw(holder, card.front.large ? 'target' : 'meaning'); }
      else if (card.front.text) {
        if (card.front.large) { const big = el('div', 'cr-card-term', card.front.text); big.dir = 'auto'; if (card.front.language) big.lang = card.front.language; front.append(big); }
        else kit.markdown(front, card.front.text, ps, 'cr-markdown cr-card-prompt');
      }
      // Which form is asked for, so the prompt has one answer.
      if (card.front.form && !card.sentence) { const form = el('p', 'cr-card-form'); formChips(form, card.front.form); front.append(form); }
      if (card.front.not?.length) {
        const not = el('p', 'cr-muted cr-card-not', 'Several of your words mean this. Not asked for here: ');
        card.front.not.forEach((other, index) => { const term = el('span', 'cr-card-not-term', other.term); term.dir = 'auto'; if (other.reading) term.title = other.reading; not.append(...(index ? [', '] : []), term, ...(other.reading ? [` (${other.reading})`] : [])); });
        front.append(not);
      }
      let input = null, gap = null, task = null;
      if (card.mode === 'cloze') { gap = mountCloze(front, card, { kit, speech, ps, answered: () => reveal() }); keys = gap.keys; }
      else if (card.mode === 'apply') { task = mountApply(front, card, { kit, ps, answered: () => reveal() }); keys = task.keys; }
      else if (card.typed) {
        input = el('input', 'cr-input cr-typed'); input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false; input.dir = 'auto';
        input.setAttribute('aria-label', 'Your answer'); input.placeholder = 'Type it, or say it aloud and reveal';
        front.append(input);
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); reveal(); } }, { signal: ps });
      }
      const back = el('div', 'cr-card-back'); back.hidden = true; box.append(back);
      const controls = el('div', 'cr-actions cr-trainer-controls'); stage.append(controls);
      const revealButton = kit.button(controls, 'Show answer', () => reveal(), ps, { variant: 'default' });
      const keyHint = el('span', 'cr-muted cr-hint', input ? 'Enter' : 'Space'); controls.append(keyHint);
      if (task) keyHint.textContent = task.input ? 'Enter to check · or show it' : `1–${card.apply.options.length} to choose · Space to show`;
      if (gap) { const tell = () => { keyHint.textContent = gap.input ? 'Enter' : '1–4 to choose · Space to show'; }; gap.onMode(tell); tell(); }
      mountAsk(stage, card.itemId, ps);
      const settings = getSettings?.();
      if (frontAudio && !quiet && settings?.tts?.autoplay !== false) void frontAudio.play();

      function reveal() {
        if (revealed || ps.aborted) return;
        revealed = true; back.hidden = false; revealButton.slot.hidden = true; controls.replaceChildren();
        // The button that was pressed is gone: keep focus in the card so the rating keys work.
        if (!(input && root.ownerDocument.activeElement === input)) box.focus();
        let suggestion = null, marked = null;
        if (gap) {
          marked = gap.finish();
          back.append(Object.assign(el('p', `cr-verdict ${marked.right ? 'cr-right' : 'cr-wrong'}`, marked.right ? '✓ Correct' : marked.given === null ? `Shown without an answer: the missing word is “${card.cloze.answer.term}”` : `✗ Not “${marked.given}”: the missing word is “${card.cloze.answer.term}”`), { role: 'status' }));
        }
        if (task) {
          marked = task.finish();
          back.append(Object.assign(el('p', `cr-verdict ${marked.right ? 'cr-right' : 'cr-wrong'}`, marked.right ? '✓ Correct' : marked.given === null ? 'Shown without an answer.' : '✗ Not right.'), { role: 'status' }));
          if (!marked.right && card.apply.type === 'typed') kit.markdown(back, `The answer: **${marked.answer}**`, ps, 'cr-markdown cr-apply-key');
          if (card.apply.why) kit.markdown(back, card.apply.why, ps, 'cr-markdown cr-apply-why');
          back.append(el('p', 'cr-muted cr-apply-idea', 'The idea this question uses:'));
        }
        if (input) {
          input.readOnly = true;
          if (input.value.trim()) {
            const right = typedMatches(card.typed.accept, input.value);
            // The right meaning in another form is a different mistake from a wrong word: say which form was typed.
            const rival = right ? null : (card.typed.rivals ?? []).find(other => typedMatches(other.accept, input.value));
            suggestion = right ? 3 : rival ? 2 : 1;
            back.append(el('p', `cr-verdict ${right ? 'cr-right' : rival ? 'cr-near' : 'cr-wrong'}`, right ? '✓ Matches'
              : rival ? `≈ Right meaning, other form: you typed ${rival.form ? `the “${rival.form}” form` : 'another word with this meaning'}${card.front.form ? `. Asked for: ${card.front.form}` : ''}`
              : '✗ Does not match — compare below'));
          }
        }
        back.append(el('hr', 'cr-card-rule'));
        const answerRow = el('div', 'cr-card-answer'); back.append(answerRow);
        let backAudio = null;
        if (card.back.audio) backAudio = speech.playButton(answerRow, kit, () => card.back.audio, ps);
        if (card.sentence) { const holder = el('div', 'cr-card-sentence'); answerRow.append(holder); draw(holder, null); }
        else kit.markdown(answerRow, card.back.text, ps, 'cr-markdown cr-card-answer-text');
        if (card.back.exampleAudio) { const row = el('div', 'cr-card-example-audio'); back.append(row); speech.playButton(row, kit, () => card.back.exampleAudio, ps, { label: 'Play example', showLabel: true }); }
        if (backAudio && card.mode !== 'listening' && settings?.tts?.autoplay !== false) void backAudio.play();
        if (practice) {
          kit.button(controls, position + 1 < deck.length ? 'Next' : 'Finish', () => advance(), ps, { variant: 'default' });
          controls.append(el('span', 'cr-muted cr-hint', 'Space'));
          keys[' '] = () => advance();
          return;
        }
        if (marked) {
          // The app has marked it: right comes back later (Good), anything else comes back soon (Again).
          const auto = marked.right ? 3 : 1, cell = el('span', 'cr-rate'); controls.append(cell);
          kit.button(cell, 'Next', () => rate(auto), ps, { variant: 'default' });
          cell.append(el('span', 'cr-muted cr-hint', `Space · back in ${card.intervals[auto]}`));
          keys[' '] = () => rate(auto); keys.Enter = () => rate(auto);
          const other = marked.right ? [2, 'That was a guess', 'Bring it back sooner'] : marked.given !== null ? [3, 'I knew it: a slip', 'Count it as right'] : null;
          if (other) { const alt = el('span', 'cr-rate'); controls.append(alt); kit.button(alt, other[1], () => rate(other[0]), ps, { variant: 'ghost', title: other[2] }); alt.append(el('span', 'cr-muted cr-hint', `back in ${card.intervals[other[0]]}`)); }
          if (task) { const fresh = el('button', 'cr-link cr-apply-rewrite', 'Wrong or dull question? Write new ones'); fresh.type = 'button'; fresh.title = 'Replaces this concept\'s practice questions. Uses one call to your planning model.'; fresh.addEventListener('click', () => { fresh.disabled = true; ctx.call('rewrite-variants', { itemId: card.itemId }).then(() => { if (!ps.aborted) fresh.textContent = 'New questions are being written.'; }, cause => { fresh.disabled = false; showError(cause); }); }, { signal: ps }); stage.append(fresh); }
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
        try {
          const next = await ctx.call('rate-card', { itemId: card.itemId, mode: card.mode, rating: value, requestId: uuid(), ...(card.cloze ? { blank: card.cloze.blank } : {}), ...(card.apply ? { variant: card.apply.id } : {}), ...within });
          if (s.aborted) return;
          if (next.rated) {
            round.push(next.rated);
            const moved = next.rated.before !== next.rated.after ? ` · ${STAGE_LABEL[next.rated.before]} → ${STAGE_LABEL[next.rated.after]}` : '';
            feedback.textContent = `${card.mode === 'cloze' || card.mode === 'apply' ? (value >= 3 ? 'Right' : value === 2 ? 'A guess' : 'Not yet') : RATINGS[value - 1][1]}: this one comes back ${whenText(next.rated.due)}${moved}`;
          }
          render(next);
        }
        catch (cause) { rating = false; showError(cause); }
      }
      keys[' '] = () => reveal();
      (gap?.input ?? task?.input ?? input ?? box).focus?.();
    }
    // A question about the card on screen ("why this ending?", "this sentence makes no sense"): answered in place by
    // the planning model, with follow-ups. It does not rate the card or move the schedule.
    function mountAsk(parent, itemId, ps) {
      const wrap = el('div', 'cr-ask'); parent.append(wrap);
      const thread = [];
      const opener = kit.button(wrap, 'Ask a question', () => open(), ps, { variant: 'ghost', title: 'Ask about this word or sentence. Uses one call to your planning model.' });
      function open() {
        opener.slot.hidden = true; wrap.classList.add('cr-ask-open');
        const log = el('div', 'cr-ask-log'); log.setAttribute('aria-live', 'polite');
        const form = el('div', 'cr-ask-form'), box = el('textarea', 'cr-input cr-ask-input'), problem = el('p', 'cr-error');
        box.rows = 2; box.placeholder = 'What does not make sense? For example: why this ending, what does this word do here, is this sentence right?'; box.setAttribute('aria-label', 'Your question about this card'); box.dir = 'auto';
        form.append(box); wrap.append(log, form, problem);
        let busy = false;
        const send = async () => {
          const question = box.value.trim(); if (busy || !question || ps.aborted) return;
          busy = true; problem.textContent = ''; button.update({ disabled: true, label: 'Asking…' });
          const turn = el('div', 'cr-ask-turn'), q = el('p', 'cr-ask-question', question), a = el('div', 'cr-ask-answer'); q.dir = 'auto';
          a.append(el('p', 'cr-muted', 'Thinking…')); turn.append(q, a); log.append(turn); box.value = '';
          try {
            const result = await ctx.call('ask-item', { itemId, question, thread });
            if (ps.aborted) return;
            thread.push({ question, answer: result.answer }); a.replaceChildren(); kit.markdown(a, result.answer, ps, 'cr-markdown');
          } catch (cause) { if (ps.aborted) return; turn.remove(); box.value = question; problem.textContent = message(cause); }
          busy = false; button.update({ disabled: false, label: thread.length ? 'Ask another' : 'Ask' }); box.focus();
        };
        const button = kit.button(form, 'Ask', () => { void send(); }, ps, { variant: 'default' });
        box.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); event.stopPropagation(); void send(); } }, { signal: ps });
        box.focus();
      }
    }
    const practiceState = () => ({ card: deck[position] ?? null, counts: {}, total: deck.length, statistics: null });
    function done(state, ps) {
      const box = el('div', 'cr-card cr-card-done'); stage.append(box);
      if (practice) {
        box.append(el('p', 'cr-card-term', '✓'), el('p', '', deck.length ? `That was all ${deck.length} item${deck.length === 1 ? '' : 's'}.` : 'There are no review items here yet. Lessons add them as you learn.'));
        const row = el('div', 'cr-actions cr-trainer-controls'); stage.append(row);
        if (deck.length) kit.button(row, 'Go again', () => { position = 0; render(practiceState()); }, ps);
        kit.button(row, 'Close', close, ps, { variant: 'default' }).slot.setAttribute('data-plugin-initial-focus', '');
        return;
      }
      const st = state.statistics;
      feedback.textContent = '';
      box.append(el('p', 'cr-card-term', '✓'), el('p', '', st.total ? 'Nothing more to review right now.' : 'There are no review items here yet.'));
      if (round.length) {
        // Where this sitting left each card: its last rating decides.
        const last = new Map(); for (const r of round) last.set(r.itemId, r);
        const cards = [...last.values()], now = Date.now(), endOfDay = new Date(now).setHours(24, 0, 0, 0);
        const forgotten = round.filter(r => r.rating === 1).length;
        const up = cards.filter(r => ['new', 'learning', 'familiar', 'known'].indexOf(r.after) > ['new', 'learning', 'familiar', 'known'].indexOf(round.find(x => x.itemId === r.itemId).before)).length;
        const today = cards.filter(r => r.due < endOfDay).length, tomorrow = cards.filter(r => r.due >= endOfDay && r.due < endOfDay + 86400000).length, later = cards.length - today - tomorrow;
        const recap = el('div', 'cr-round'); box.append(recap);
        recap.append(el('p', 'cr-round-line', `This sitting: ${cards.length} card${cards.length === 1 ? '' : 's'}, ${round.length} answer${round.length === 1 ? '' : 's'}${forgotten ? `, ${forgotten} marked Again` : ''}.`));
        if (up) recap.append(el('p', 'cr-round-line', `${up} moved up a stage.`));
        recap.append(el('p', 'cr-round-line', `Coming back: ${[today ? `${today} later today` : '', tomorrow ? `${tomorrow} tomorrow` : '', later ? `${later} after that` : ''].filter(Boolean).join(', ')}.`));
      }
      if (state.nextDueAt) box.append(el('p', 'cr-muted', `The next card is ready at ${new Date(state.nextDueAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`));
      if (st.total) box.append(el('p', 'cr-muted', `${st.total} items: ${st.states.review} in review, ${st.states.learning + st.states.relearning} being learned, ${st.states.new} not started.`));
      const row = el('div', 'cr-actions cr-trainer-controls'); stage.append(row);
      const closeButton = kit.button(row, 'Close', close, ps, { variant: 'default' });
      closeButton.slot.setAttribute('data-plugin-initial-focus', '');
    }
    root.addEventListener('keydown', event => {
      // A held or bounced key must not pick a choice and then rate the card with the same press.
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      // A typed answer that has been revealed is read-only: the rating keys work from there.
      if (target instanceof HTMLElement && !(target instanceof HTMLInputElement && target.readOnly) && (target.matches('input, textarea, select') || target.isContentEditable)) return;
      // On a button, Space and Enter press that button; the other keys still work.
      if (target instanceof HTMLElement && target.matches('button') && (event.key === ' ' || event.key === 'Enter')) return;
      const action = keys[event.key];
      if (action) { event.preventDefault(); action(); }
    }, { signal: s });
    stage.append(el('p', 'cr-muted', 'Loading…'));
    if (practice) (unitId ? ctx.call('unit-practice', { unitId, ...(gaps ? { cloze: true } : kinds ? { kinds } : {}) }) : ctx.call('practice-cards', within)).then(result => { if (s.aborted) return; deck = result.cards; position = 0; render(practiceState()); }).catch(showError);
    else ctx.call('next-card', within).then(state => { if (!s.aborted) render(state); }).catch(showError);
    return () => { scope.abort(); speech.stop(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}
