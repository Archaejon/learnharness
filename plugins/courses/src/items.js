// Browse, add, edit and import the review items of one course or vocabulary list.
import { el, lifetime, message } from './ui.js';

const KINDS = [['vocab', 'Vocabulary'], ['pattern', 'Pattern'], ['concept', 'Concept'], ['fact', 'Fact'], ['skill', 'Skill']];
const STATE = ['New', 'Learning', 'Review', 'Relearning'];
const dueText = item => {
  if (item.suspended) return 'Suspended';
  if (item.schedule.state === 0) return 'Not started';
  if (item.due) return 'Due now';
  const days = Math.max(1, Math.round((item.schedule.due - Date.now()) / 86400000));
  return item.schedule.due - Date.now() < 1.5 * 86400000 ? 'Due tomorrow' : `Due in ${days} days`;
};

const MAX_ANKI_BYTES = 20_000_000;
/** A chosen file as base64, for the JSON-only backend call. */
async function fileBase64(file) {
  if (file.size > MAX_ANKI_BYTES) throw new Error('That file is larger than 20 MB. Export a smaller deck from Anki, or export without media.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function openItems({ ctx, kit, speech, course, signal, onChanged, review }) {
  let handle;
  handle = ctx.ui.openSurface({ title: `Review items: ${course.title}`, background: 'opaque', onClose: () => { speech.stop(); onChanged?.(); }, content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-items'); container.append(root);
    const head = el('div', 'cr-items-head'), error = el('p', 'cr-error'), summary = el('p', 'cr-muted'), list = el('div', 'cr-items-list');
    error.setAttribute('role', 'alert');
    head.append(el('h2', 'cr-quiz-title', `Review items: ${course.title}`));
    const tools = el('div', 'cr-actions');
    const search = el('input', 'cr-input cr-items-search'); search.type = 'search'; search.placeholder = 'Search…'; search.setAttribute('aria-label', 'Search review items'); search.dir = 'auto';
    tools.append(search); root.append(head, tools, error, summary, list);
    let items = [], render = lifetime(s);
    const showError = cause => { if (!s.aborted) error.textContent = cause ? message(cause) : ''; };
    const load = async () => { items = await ctx.call('list-items', { courseId: course.id }); if (!s.aborted) draw(); };
    const changed = async () => { onChanged?.(); await load(); };

    kit.button(tools, 'Add item', () => editDialog(null), s, { variant: 'default' });
    kit.button(tools, 'Import vocabulary…', () => importDialog(), s);
    if (review) kit.button(tools, 'Review now', () => { handle?.dispose(); review(); }, s);

    function itemFields(body, item, language) {
      const kind = kit.field(body, 'Kind', '', 'select');
      for (const [value, label] of KINDS) { const option = Object.assign(el('option', '', label), { value }); if (value === (item?.kind ?? 'vocab')) option.setAttribute('selected', ''); kind.append(option); }
      const vocab = el('div', 'cr-vocab-fields'), generic = el('div');
      body.append(vocab, generic);
      const f = item?.fields ?? {};
      const term = kit.field(vocab, 'Word or phrase (in its own script)', f.term ?? ''); term.dir = 'auto'; term.setAttribute('data-plugin-initial-focus', '');
      const reading = kit.field(vocab, 'Transliteration (optional)', f.reading ?? '');
      const meaning = kit.field(vocab, 'Meaning', f.meaning ?? (item?.kind === 'vocab' ? item.prompt : ''));
      const form = kit.field(vocab, 'Form: who, gender, number (optional)', f.form ?? ''); form.placeholder = 'speaking to a woman';
      const literal = kit.field(vocab, 'Literal, word for word (optional)', f.literal ?? '');
      const example = kit.field(vocab, 'Example sentence (optional)', f.example ?? ''); example.dir = 'auto';
      const exampleMeaning = kit.field(vocab, 'Example meaning (optional)', f.exampleMeaning ?? '');
      const lang = kit.field(vocab, 'Language tag (for audio)', f.language ?? language ?? ''); lang.placeholder = 'ar-SY, fa-IR, he…';
      const prompt = kit.field(generic, 'Question (Markdown)', item && item.kind !== 'vocab' ? item.prompt : '', 'textarea');
      const answer = kit.field(generic, 'Answer (Markdown)', item && item.kind !== 'vocab' ? item.answer : '', 'textarea');
      // Browsers report the live choice as select.value; fall back to the option list where that is not implemented.
      const chosen = () => KINDS.some(([value]) => value === kind.value) ? kind.value : [...kind.querySelectorAll('option')].find(option => option.selected === true || option.hasAttribute('selected'))?.value ?? 'vocab';
      const sync = () => { const isVocab = chosen() === 'vocab'; vocab.hidden = !isVocab; generic.hidden = isVocab; };
      kind.addEventListener('change', sync); sync();
      return () => chosen() === 'vocab'
        ? { kind: 'vocab', prompt: meaning.value, answer: term.value, fields: { term: term.value, reading: reading.value, meaning: meaning.value, form: form.value, literal: literal.value, example: example.value, exampleMeaning: exampleMeaning.value, language: lang.value, ...(f.exampleReading ? { exampleReading: f.exampleReading } : {}), ...(f.note ? { note: f.note } : {}) } }
        : { kind: chosen(), prompt: prompt.value, answer: answer.value };
    }
    function editDialog(item) {
      kit.dialog(item ? 'Edit review item' : 'Add review item', s, ({ root: body, actions, signal: ds, run, close }) => {
        const read = itemFields(body, item, course.language);
        if (item) body.append(el('p', 'cr-muted', 'Editing the text does not reset the review schedule.'));
        kit.button(actions, 'Save', run(async () => {
          if (item) await ctx.call('update-item', { itemId: item.id, item: read() });
          else await ctx.call('add-item', { courseId: course.id, item: read() });
          close(); await changed();
        }), ds, { variant: 'default' });
        if (item) {
          kit.button(actions, item.suspended ? 'Resume reviews' : 'Suspend', run(async () => { await ctx.call('update-item', { itemId: item.id, suspended: !item.suspended }); close(); await changed(); }), ds);
          kit.button(actions, 'Delete', run(async () => { await ctx.call('delete-items', { itemIds: [item.id] }); close(); await changed(); }), ds, { variant: 'destructive' });
        }
      });
    }
    function importDialog() {
      kit.dialog('Import vocabulary', s, ({ root: body, actions, signal: ds, run, close }) => {
        const intro = el('p', 'cr-muted', 'One entry per line: word, meaning, then optionally transliteration, example and example meaning. Separate columns with a tab (as exported by spreadsheet and flashcard apps), or with " | " or ";". Words already in this list are skipped.');
        body.append(intro);
        const text = kit.field(body, 'Entries', '', 'textarea'); text.dir = 'auto'; text.setAttribute('data-plugin-initial-focus', '');
        text.placeholder = 'بيت | house | bēt\nشو أخبارك؟ | how are you? | šū ʾaxbārak';
        const lang = kit.field(body, 'Language tag (for audio)', course.language ?? ''); lang.placeholder = 'ar-SY, fa-IR, he…';
        const file = kit.field(body, 'Choose Anki file (.apkg)…', '', 'file'); file.accept = '.apkg';
        const deck = el('div', 'cr-anki'), result = el('p', 'cr-muted'); body.append(deck, result);
        const report = outcome => `Added ${outcome.added}, skipped ${outcome.skipped} already present. Not imported: ${outcome.problems.slice(0, 5).join(' ')}${outcome.problems.length > 5 ? ` …and ${outcome.problems.length - 5} more.` : ''}`;
        let anki = null; // once a package is chosen: () => the anki-import input
        file.addEventListener('change', run(async () => {
          const chosenFile = file.files?.[0];
          anki = null; deck.replaceChildren(); result.textContent = '';
          intro.hidden = text.parentElement.hidden = !!chosenFile;
          if (!chosenFile) return;
          anki = () => { throw new Error('The Anki file is still being read.'); };
          try {
            const preview = await ctx.call('anki-preview', { base64: await fileBase64(chosenFile) });
            if (ds.aborted || file.files?.[0] !== chosenFile) return;
            anki = ankiFields(deck, preview);
          } catch (cause) { if (file.files?.[0] === chosenFile) { anki = null; intro.hidden = text.parentElement.hidden = false; try { file.value = ''; } catch { /* the choice stays shown */ } } throw cause; }
        }), { signal: ds });
        kit.button(actions, 'Import', run(async () => {
          const outcome = anki
            ? await ctx.call('anki-import', { courseId: course.id, language: lang.value, ...anki() })
            : await ctx.call('import-items', { courseId: course.id, text: text.value, language: lang.value });
          if (ds.aborted) return;
          await changed();
          if (outcome.problems.length) { result.textContent = report(outcome); text.value = ''; }
          else close();
        }), ds, { variant: 'default' });
      });
    }
    /** Shows what an Anki package holds and which of its fields go where; returns a reader for the choices. */
    function ankiFields(parent, preview) {
      const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
      parent.append(el('p', 'cr-muted', [`${count(preview.decks.length, 'deck')} · ${count(preview.noteCount, 'note')}. Each note becomes one vocabulary item; words already in this list are skipped.`, ...preview.notices].join(' ')));
      // Browsers report the live choice as select.value; fall back to the option list where that is not implemented.
      const picked = select => { const options = [...select.querySelectorAll('option')]; return options.some(option => option.value === select.value) ? select.value : (options.find(option => option.selected === true || option.hasAttribute('selected')) ?? options[0])?.value ?? ''; };
      const choice = (into, label, options, selected) => {
        const select = kit.field(into, label, '', 'select');
        for (const [value, name] of options) { const option = Object.assign(el('option', '', name), { value: String(value) }); option.dir = 'auto'; if (String(value) === String(selected ?? '')) option.setAttribute('selected', ''); select.append(option); }
        return select;
      };
      const deckChoice = preview.decks.length > 1 ? choice(parent, 'Deck', [['', 'All decks'], ...preview.decks.map(d => [d.name, d.name])], '') : null;
      const typeChoice = preview.fieldSets.length > 1 ? choice(parent, 'Note type', preview.fieldSets.map((set, index) => [index, `${set.name} (${count(set.count, 'note')})`]), 0) : null;
      const mapping = el('div'); parent.append(mapping);
      const TARGETS = [['term', 'Word or phrase'], ['meaning', 'Meaning'], ['reading', 'Transliteration (optional)'], ['example', 'Example (optional)'], ['exampleMeaning', 'Example meaning (optional)']];
      let selects = {};
      const setIndex = () => typeChoice ? Number(picked(typeChoice)) || 0 : 0;
      const drawMapping = () => {
        const set = preview.fieldSets[setIndex()];
        mapping.replaceChildren(); selects = {};
        const fields = set.fieldNames.map((name, index) => [index, set.sample[index] ? `${name}: ${set.sample[index]}` : name]);
        for (const [key, label] of TARGETS) selects[key] = choice(mapping, label, key === 'term' || key === 'meaning' ? fields : [['', 'None'], ...fields], set.suggested?.[key] ?? (key === 'term' ? 0 : key === 'meaning' ? Math.min(1, fields.length - 1) : ''));
      };
      typeChoice?.addEventListener('change', drawMapping); drawMapping();
      return () => ({
        token: preview.token, fieldSetIndex: setIndex(), ...(deckChoice && picked(deckChoice) ? { deckName: picked(deckChoice) } : {}),
        mapping: Object.fromEntries(Object.entries(selects).map(([key, select]) => [key, picked(select)]).filter(([, value]) => value !== '').map(([key, value]) => [key, Number(value)])),
      });
    }
    function draw() {
      render.abort(); render = lifetime(s); list.replaceChildren();
      const rs = render.signal, query = search.value.trim().toLowerCase();
      const shown = items.filter(i => !query || [i.prompt, i.answer, ...Object.values(i.fields ?? {})].some(v => String(v).toLowerCase().includes(query)))
        .sort((a, b) => Number(b.due) - Number(a.due) || a.schedule.due - b.schedule.due);
      const due = items.filter(i => i.due).length, fresh = items.filter(i => i.schedule.state === 0 && !i.suspended).length;
      summary.textContent = items.length ? `${items.length} item${items.length === 1 ? '' : 's'} · ${due} due now${fresh ? ` · ${fresh} not started` : ''}${query ? ` · ${shown.length} match${shown.length === 1 ? '' : 'es'}` : ''}` : 'No review items yet. Lessons add them as you learn, or add your own.';
      for (const item of shown.slice(0, 400)) {
        const row = el('div', `cr-item${item.suspended ? ' cr-item-suspended' : ''}`); list.append(row);
        const f = item.fields ?? {};
        if (item.kind === 'vocab' && f.term && speech.enabled()) speech.playButton(row, kit, () => ({ text: f.term, language: f.language }), rs);
        const main = el('button', 'cr-item-main'); main.type = 'button';
        const front = el('span', 'cr-item-front', item.kind === 'vocab' && f.term ? f.term : item.prompt); front.dir = 'auto';
        const back = el('span', 'cr-muted cr-item-back', item.kind === 'vocab' && f.term ? [f.reading, f.meaning ?? item.prompt].filter(Boolean).join(' · ') : item.answer);
        main.append(front, back); main.addEventListener('click', () => editDialog(item), { signal: rs });
        row.append(main, el('span', 'cr-muted cr-item-kind', KINDS.find(k => k[0] === item.kind)?.[1] ?? item.kind), el('span', `cr-item-due${item.due ? ' cr-due' : ' cr-muted'}`, `${STATE[item.schedule.state]} · ${dueText(item)}`));
      }
      if (shown.length > 400) list.append(el('p', 'cr-muted', `Showing the first 400 of ${shown.length}. Search to narrow the list.`));
    }
    search.addEventListener('input', () => draw(), { signal: s });
    load().catch(showError);
    return () => { scope.abort(); speech.stop(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}
