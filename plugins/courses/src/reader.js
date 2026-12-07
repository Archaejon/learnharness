// Reading and listening practice for a course: a library of texts at the
// learner's level, ways to add one (written for them, open sources, pasted or
// imported), and the reader itself. Translations stay hidden until asked for:
// the point is to understand the text, not to read the English.
import { el, lifetime, message, percent } from './ui.js';
import { createVideoPane } from './watch.js';

const SOURCE_NAME = { generated: 'Written for you', tatoeba: 'Sentences', sefaria: 'Sefaria', quran: 'Quran', pasted: 'Your text', page: 'Web page' };
const minutes = seconds => (seconds >= 60 ? `${Math.round(seconds / 60)} min` : seconds > 0 ? '<1 min' : '0 min');
const known = share => (share === null || share === undefined ? '' : `${percent(share)} known`);
/** How readable a text is for input practice, from the share of its words the learner holds. */
const fit = share => (share === null || share === undefined ? null : share >= 0.98 ? ['Easy', 'cr-right'] : share >= 0.88 ? ['Right level', 'cr-right'] : share >= 0.7 ? ['Stretch', 'cr-partial'] : ['Hard', 'cr-wrong']);

export function openInput({ ctx, kit, speech, course, unit = null, signal, onChanged, tab: firstTab = 'texts' }) {
  let handle;
  handle = ctx.ui.openSurface({ title: `Reading: ${course.title}`, background: 'opaque', onClose: () => speech.stop(), content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-input-home'); container.append(root);
    const error = el('p', 'cr-error'); error.setAttribute('role', 'alert');
    const guarded = action => async (...args) => { error.textContent = ''; try { await action(...args); } catch (cause) { if (!s.aborted) error.textContent = message(cause); } };
    let library = null, render = lifetime(s), tab = firstTab === 'videos' ? 'videos' : 'texts';
    const apply = value => { library = value; draw(); onChanged?.(); };
    const videos = createVideoPane({ ctx, kit, course, unit, signal: s, onChanged });
    videos.onRedraw(() => { if (library) draw(); });
    const load = async () => { [library] = await Promise.all([ctx.call('input-library', { courseId: course.id }), videos.load()]); draw(); };
    const openReading = id => openReader({ ctx, kit, speech, course, readingId: id, signal: s, onChanged: () => { void load().catch(() => {}); onChanged?.(); } });

    function draw() {
      render.abort(); render = lifetime(s); const rs = render.signal;
      root.replaceChildren();
      root.append(el('p', 'cr-muted', course.title), el('h2', 'cr-quiz-title', unit ? `Reading for “${unit.title}”` : 'Reading and listening'));
      const watching = videos.library();
      const tabs = el('div', 'cr-tabs'); tabs.setAttribute('role', 'tablist'); root.append(tabs);
      for (const [id, label] of [['texts', `Texts · ${library.readings.length}`], ['videos', `Videos · ${watching.videos.length}`]]) {
        const button = el('button', `cr-tab${tab === id ? ' cr-tab-on' : ''}`, label); button.type = 'button'; button.setAttribute('role', 'tab'); button.setAttribute('aria-selected', String(tab === id));
        button.addEventListener('click', () => { tab = id; draw(); }, { signal: rs }); tabs.append(button);
      }
      if (tab === 'texts') root.append(el('p', 'cr-muted', 'Texts you can mostly understand already. Read for meaning; open a translation only when you are stuck. Words are coloured by how well you know them: blue is new, yellow is being learned. Tap a word for its meaning.'));
      const stats = el('div', 'cr-input-stats'); root.append(stats);
      if (tab === 'texts') stats.append(el('span', '', `${library.finished} of ${library.readings.length} read`), el('span', '', `${minutes(library.seconds)} of reading`), el('span', '', `${(library.wordsRead ?? 0).toLocaleString()} words read`), el('span', '', `${library.knownWords} words held`), ...(library.listens ? [el('span', '', `${minutes(library.listenSeconds)} listened`)] : []));
      else stats.append(el('span', '', `${watching.watched} of ${watching.videos.length} watched`), el('span', '', `${minutes(watching.seconds)} of listening`));
      const levelLabel = el('label', 'cr-input-level'); levelLabel.append(el('span', 'cr-muted', 'Level'));
      const level = el('select', 'cr-input'); level.setAttribute('aria-label', 'Your level in this language');
      level.append(Object.assign(el('option', '', 'Not set'), { value: '' }));
      for (const code of library.levels) { const option = Object.assign(el('option', '', code), { value: code }); if (code === library.level) option.selected = true; level.append(option); }
      level.addEventListener('change', guarded(async () => { const next = await ctx.call('input-set-level', { courseId: course.id, level: level.value || null }); await videos.load(); apply(next); }), { signal: rs });
      levelLabel.append(level); stats.append(levelLabel);
      // The language tag decides which sources and voices apply; older courses may not have one.
      const languageLabel = el('label', 'cr-input-level cr-input-language'); languageLabel.append(el('span', 'cr-muted', 'Language'));
      const language = el('input', 'cr-input'); language.value = library.language ?? ''; language.placeholder = 'e.g. ar-SY, fa, he'; language.size = 8; language.setAttribute('aria-label', 'Language tag of this course');
      language.addEventListener('change', guarded(async () => { const next = await ctx.call('input-set-language', { courseId: course.id, language: language.value.trim() }); await videos.load(); apply(next); }), { signal: rs });
      languageLabel.append(language); stats.append(languageLabel);
      if (!library.language) root.append(el('p', 'cr-due', 'Set this course’s language (for example ar-SY for Damascene, fa for Persian, he for Hebrew, jdt for Juhuri) to get sentence search, starter channels and the right voice.'));
      if (tab === 'videos') { videos.draw(root, rs, guarded, error); return; }

      const add = el('div', 'cr-actions cr-input-add'); root.append(add);
      kit.button(add, 'Write one for me', () => generateDialog(), rs, { variant: 'default' });
      if (library.sources.tatoeba) kit.button(add, 'Find sentences', () => sentencesDialog(), rs);
      if (library.sources.sefaria) kit.button(add, 'From Sefaria', () => referenceDialog('sefaria'), rs);
      if (library.sources.quran) kit.button(add, 'From the Quran', () => referenceDialog('quran'), rs);
      kit.button(add, 'Paste or import', () => pasteDialog(), rs);
      root.append(error);

      for (const job of library.jobs) {
        const row = el('div', 'cr-input-job'); root.append(row);
        const what = job.kind === 'passage' ? 'Writing a passage' : `Translating “${job.title ?? 'your text'}”`;
        if (job.status === 'working') row.append(el('span', 'cr-working', `${what}… ${job.activity && !['running', 'queued'].includes(job.activity) ? job.activity : 'This takes a minute or two.'}`));
        else { row.append(Object.assign(el('span', 'cr-error', job.error || `${what} failed.`), { role: 'alert' })); kit.button(row, 'Dismiss', guarded(async () => apply(await ctx.call('input-dismiss-job', { courseId: course.id, jobId: job.id }))), rs, { variant: 'ghost' }); }
      }

      const shown = unit ? library.readings.filter(r => !r.unitId || r.unitId === unit.id) : library.readings;
      if (!shown.length && !library.jobs.length) root.append(el('p', 'cr-muted cr-input-empty', 'Nothing here yet. Start with “Write one for me”: a short text made from the words you have been taught.'));
      const list = el('div', 'cr-input-list'); root.append(list);
      for (const reading of shown) {
        const row = el('div', `cr-input-row${reading.finishedAt ? ' cr-input-read' : ''}`); list.append(row);
        const main = el('button', 'cr-input-open'); main.type = 'button'; row.append(main);
        main.append(el('span', 'cr-input-title', reading.title));
        const detail = el('span', 'cr-muted cr-input-detail'); main.append(detail);
        const grade = fit(reading.coverage);
        detail.append(el('span', '', SOURCE_NAME[reading.source] ?? reading.source), el('span', '', `${reading.segments} line${reading.segments === 1 ? '' : 's'}`));
        if (grade) detail.append(el('span', grade[1], `${grade[0]} · ${known(reading.coverage)}`));
        if (reading.machine) detail.append(el('span', '', 'machine-made'));
        if (reading.finishedAt) detail.append(el('span', 'cr-right', 'Read'));
        main.addEventListener('click', () => openReading(reading.id), { signal: rs });
        kit.button(row, 'Delete', guarded(async () => apply(await ctx.call('input-delete', { readingId: reading.id }))), rs, { variant: 'ghost' });
      }
    }

    // ── adding a text ──────────────────────────────────────────────────────
    function generateDialog() {
      kit.dialog('Write a passage for me', s, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', `A short story or dialogue written from the ${library.knownWords} words you hold${unit ? ` and the material of “${unit.title}”` : ''}, with a few new ones. It is written by the planning model, so treat an odd-looking form as a question for your teacher.`));
        const count = kit.field(body, 'New words to introduce (0–8)', 4, 'number'); count.min = '0'; count.max = '8';
        kit.button(actions, 'Write it', run(async () => { apply((await ctx.call('input-generate', { courseId: course.id, unitId: unit?.id ?? null, newWords: Number(count.value) })).library); close(); }), ds, { variant: 'default' });
      });
    }
    function sentencesDialog() {
      kit.dialog('Find sentences', s, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', 'Translated sentences from Tatoeba, written by volunteers. The ones you know most of come first.'));
        const query = kit.field(body, 'Containing the word (optional)', ''); query.dir = 'auto'; query.setAttribute('data-plugin-initial-focus', '');
        const max = kit.field(body, 'Longest sentence, in words', 8, 'number'); max.min = '2'; max.max = '40';
        const results = el('div', 'cr-input-results'); body.append(results);
        let found = [];
        const search = run(async () => {
          results.replaceChildren(el('p', 'cr-muted', 'Searching…'));
          const answer = await ctx.call('input-preview', { courseId: course.id, source: 'tatoeba', query: query.value, maxWords: Number(max.value) || 8 });
          found = answer.sentences; results.replaceChildren();
          if (!found.length) { results.append(el('p', 'cr-muted', 'No sentences found. Try without a word, or allow longer sentences.')); return; }
          results.append(el('p', 'cr-muted', `${answer.total} sentences in this language on Tatoeba. Untick any you do not want.`));
          found.forEach((sentence, i) => {
            const row = el('label', 'cr-input-pick'), box = el('input'); box.type = 'checkbox'; box.checked = i < 12; box.dataset.index = String(i);
            const text = el('span', 'cr-input-pick-text'); text.append(Object.assign(el('span', 'cr-input-target', sentence.target), { dir: 'auto' }), el('span', 'cr-muted', `${sentence.meaning} · ${percent(sentence.share)} known`));
            row.append(box, text); results.append(row);
          });
        });
        kit.button(actions, 'Search', search, ds);
        kit.button(actions, 'Add as a reading', run(async () => {
          const chosen = [...results.querySelectorAll('input[type=checkbox]')].filter(box => box.checked).map(box => found[Number(box.dataset.index)]);
          if (!chosen.length) throw new Error('Search first, then keep at least one sentence ticked.');
          const title = query.value.trim() ? `Sentences with “${query.value.trim()}”` : `Sentences (${new Date().toLocaleDateString()})`;
          apply((await ctx.call('input-save', { courseId: course.id, unitId: unit?.id ?? null, reading: { source: 'tatoeba', title, segments: chosen.map(c => ({ ref: c.ref, target: c.target, meaning: c.meaning })), attribution: 'Sentences and translations from Tatoeba (tatoeba.org), CC BY 2.0 FR.' } })).library); close();
        }), ds, { variant: 'default' });
      });
    }
    function referenceDialog(source) {
      const sefaria = source === 'sefaria';
      kit.dialog(sefaria ? 'Add a text from Sefaria' : 'Add verses from the Quran', s, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', sefaria ? 'Name a passage as Sefaria does: “Genesis 12:1-9”, “Pirkei Avot 1”, “Berakhot 2a”, “Zohar 1:15a”. The original and an English translation are brought in side by side.' : 'A surah number, optionally with verses: “112”, “2:255”, “18:1-10”. Arabic in Uthmani script, with transliteration and the Saheeh International translation.'));
        const ref = kit.field(body, sefaria ? 'Passage' : 'Surah and verses', ''); ref.setAttribute('data-plugin-initial-focus', ''); ref.dir = 'auto';
        let cantillation = null;
        if (sefaria) {
          const options = el('datalist'); options.id = `cr-names-${Math.random().toString(36).slice(2)}`; ref.setAttribute('list', options.id); body.append(options);
          let timer = null;
          ref.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(async () => { try { const names = await ctx.call('input-names', { query: ref.value }); if (!ds.aborted) options.replaceChildren(...names.map(name => Object.assign(el('option'), { value: name }))); } catch { /* suggestions are optional */ } }, 300); }, { signal: ds });
          const row = el('label', 'cr-input-pick'); cantillation = el('input'); cantillation.type = 'checkbox'; row.append(cantillation, el('span', '', 'Keep cantillation marks (vowel points are always kept)')); body.append(row);
        }
        const preview = el('div', 'cr-input-results'); body.append(preview);
        let fetched = null;
        // A preview belongs to the passage it was fetched for.
        const stale = () => { fetched = null; }; ref.addEventListener('input', stale, { signal: ds }); cantillation?.addEventListener('change', stale, { signal: ds });
        const look = run(async () => {
          preview.replaceChildren(el('p', 'cr-muted', 'Fetching…')); fetched = null;
          const answer = await ctx.call('input-preview', { courseId: course.id, source, ref: ref.value, ...(cantillation?.checked ? { cantillation: true } : {}) });
          fetched = answer.reading; preview.replaceChildren();
          preview.append(el('p', '', `${fetched.title}: ${fetched.segments.length} line${fetched.segments.length === 1 ? '' : 's'}, ${answer.coverage.words} words${answer.coverage.words ? `, ${percent(answer.coverage.share)} known` : ''}.`));
          for (const segment of fetched.segments.slice(0, 3)) preview.append(Object.assign(el('p', 'cr-input-target', segment.target), { dir: 'auto' }), el('p', 'cr-muted', segment.meaning || '(no translation in this version)'));
          if (fetched.segments.length > 3) preview.append(el('p', 'cr-muted', '…'));
          preview.append(el('p', 'cr-muted', fetched.attribution));
        });
        kit.button(actions, 'Preview', look, ds);
        kit.button(actions, 'Add', run(async () => {
          if (!fetched) await look();
          if (!fetched) return;
          const saved = await ctx.call('input-save', { courseId: course.id, unitId: unit?.id ?? null, reading: fetched });
          apply(saved.library); close(); openReading(saved.readingId);
        }), ds, { variant: 'default' });
      });
    }
    function pasteDialog() {
      kit.dialog('Paste or import a text', s, ({ root: body, actions, signal: ds, run, close }) => {
        body.append(el('p', 'cr-muted', 'For anything you have found yourself: a story, an article, song words. Paste it, or give a web address and fetch the page’s text, then trim it to the part you want.'));
        const url = kit.field(body, 'Web address (optional)', '', 'url'); url.placeholder = 'https://…';
        const fetchRow = el('div', 'cr-actions'); body.append(fetchRow);
        const title = kit.field(body, 'Title', '');
        const text = kit.field(body, 'Text (one sentence or line per line works best)', '', 'textarea'); text.dir = 'auto'; text.rows = 8;
        kit.button(fetchRow, 'Fetch page text', run(async () => {
          const { page } = await ctx.call('input-preview', { courseId: course.id, source: 'page', url: url.value });
          text.value = page.text; if (!title.value.trim()) title.value = page.title;
        }), ds);
        const translation = kit.field(body, 'Your translation, line for line (optional)', '', 'textarea'); translation.rows = 4;
        const row = el('label', 'cr-input-pick'), machine = el('input'); machine.type = 'checkbox'; machine.checked = true;
        row.append(machine, el('span', '', 'If I give no translation, have the planning model translate and transliterate it (marked as unchecked)')); body.append(row);
        kit.button(actions, 'Add', run(async () => {
          const saved = await ctx.call('input-paste', { courseId: course.id, unitId: unit?.id ?? null, title: title.value, text: text.value, translation: translation.value, translate: machine.checked, ...(url.value.trim() ? { url: url.value.trim() } : {}) });
          apply(saved.library); close(); if (saved.readingId) openReading(saved.readingId);
        }), ds, { variant: 'default' });
      });
    }

    load().catch(cause => { if (!s.aborted) root.replaceChildren(Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); });
    // Background jobs finish while this page is open.
    const off = ctx.onNotification?.(event => { if (event.topic === 'changed' && library && !s.aborted) void load().catch(() => {}); });
    return () => { off?.(); scope.abort(); root.remove(); };
  } }, { signal });
  return handle;
}

/** One text, read line by line. Time on the page is counted while the window is visible. */
export function openReader({ ctx, kit, speech, course, readingId, signal, onChanged }) {
  let handle;
  handle = ctx.ui.openSurface({ title: 'Reading', background: 'opaque', onClose: () => speech.stop(), content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-reader'); container.append(root);
    const trouble = Object.assign(el('p', 'cr-error'), { role: 'alert' });
    const safe = action => async (...args) => { trouble.textContent = ''; try { await action(...args); } catch (cause) { if (!s.aborted) trouble.textContent = message(cause); } };
    let started = Date.now(), counted = 0, reported = false;
    const pause = () => { if (started) { counted += Date.now() - started; started = 0; } };
    const resume = () => { if (!started && !document.hidden) started = Date.now(); };
    document.addEventListener('visibilitychange', () => (document.hidden ? pause() : resume()), { signal: s });
    const report = async finished => {
      pause(); const seconds = Math.round(counted / 1000); counted = 0; resume();
      if (seconds < 3 && finished === undefined) return;
      try { await ctx.call('input-progress', { readingId, seconds, ...(finished === undefined ? {} : { finished }) }); onChanged?.(); }
      catch (cause) { if (finished !== undefined) throw cause; /* time alone is a convenience */ }
    };

    const STATUS = { new: 'New to you', learning: 'Learning', familiar: 'Familiar', known: 'Known' };
    const bare = text => text.replace(/^[\s.,;:!?"'«»“”()\[\]،؛؟־׃]+|[\s.,;:!?"'«»“”()\[\]،؛؟׃]+$/gu, '');
    let openPanel = null;
    // What the learner switched on stays on when the text is redrawn after a change.
    let view = lifetime(s), showMeaning = false, showReading = false, plain = false, listening = null;
    const openLines = new Set();
    /** The word panel: what the word means, and what to do with it. Opens under the line it was tapped in. */
    function wordPanel(row, span, word, segment, language, at) {
      openPanel?.close();
      const panel = el('div', 'cr-word-panel'), ps = lifetime(s);
      const close = (refocus = false) => { ps.abort(); panel.remove(); span.classList.remove('cr-word-open'); span.setAttribute('aria-expanded', 'false'); if (openPanel?.panel === panel) openPanel = null; if (refocus) span.focus({ preventScroll: true }); };
      openPanel = { panel, close }; span.classList.add('cr-word-open'); span.setAttribute('aria-expanded', 'true'); row.append(panel);
      panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(true); } }, { signal: ps.signal });
      const head = el('div', 'cr-word-head'); panel.append(head);
      head.append(Object.assign(el('span', 'cr-word-term', bare(word.text)), { dir: 'auto' }), el('span', `cr-word-status cr-status-${word.status}`, word.marked ? 'Marked as known' : STATUS[word.status]));
      if (speech.enabled()) speech.playButton(head, kit, () => ({ text: bare(word.text), language }), ps.signal, { label: 'Play' });
      const problem = Object.assign(el('p', 'cr-error'), { role: 'alert' });
      const guard = action => async () => { problem.textContent = ''; try { await action(); } catch (cause) { if (!ps.signal.aborted) problem.textContent = message(cause); } };
      const actions = el('div', 'cr-actions cr-word-actions');
      if (word.item) {
        // Already in the review list: show it, nothing to decide.
        const line = el('p', 'cr-word-meaning'); line.append(Object.assign(el('span', 'cr-input-target', word.item.term), { dir: 'auto' }), word.item.reading ? ` (${word.item.reading})` : '', ` — ${word.item.meaning}`, word.item.form ? ` · ${word.item.form}` : '');
        panel.append(line, el('p', 'cr-muted', `In your review list · ${STATUS[word.item.stage === 'new' ? 'learning' : word.item.stage]}${word.item.stage === 'new' ? ', not started' : ''}`));
      } else {
        const gloss = word.gloss ?? null;
        const meaning = el('input', 'cr-input'), reading = el('input', 'cr-input');
        meaning.placeholder = 'Meaning'; meaning.setAttribute('aria-label', 'Meaning'); meaning.value = gloss?.meaning ?? '';
        reading.placeholder = 'Pronunciation (optional)'; reading.setAttribute('aria-label', 'Pronunciation'); reading.value = gloss?.reading ?? '';
        const fields = el('div', 'cr-word-fields'); fields.append(meaning, reading); panel.append(fields);
        if (gloss?.base) panel.append(el('p', 'cr-muted', `Dictionary form: ${gloss.base}`));
        if (!gloss) {
          const look = kit.button(actions, 'Look up', guard(async () => {
            look.update({ label: 'Looking up…', disabled: true });
            try { await ctx.call('input-lookup', { readingId, words: [word.text] }); await reload(at); } finally { if (!ps.signal.aborted) look.update({ label: 'Look up', disabled: false }); }
          }), ps.signal, { title: 'Ask your planning model what this word means here (one model call)' });
        }
        kit.button(actions, 'Keep for review', guard(async () => {
          if (!meaning.value.trim()) throw new Error('Give the meaning first, or use Look up.');
          const term = bare(word.text);
          await ctx.call('add-item', { courseId: course.id, item: { kind: 'vocab', prompt: meaning.value.trim(), answer: term, fields: { term, meaning: meaning.value.trim(), ...(reading.value.trim() ? { reading: reading.value.trim() } : {}), example: segment.target, ...(segment.meaning ? { exampleMeaning: segment.meaning } : {}), ...(language ? { language } : {}) } } });
          onChanged?.(); await reload();
        }), ps.signal, { variant: 'default', title: 'Add it to your review list with this line as its example' });
        if (word.status === 'new') kit.button(actions, 'I know this', guard(async () => { await ctx.call('input-mark-known', { readingId, words: [word.text] }); onChanged?.(); await reload(); }), ps.signal, { title: 'Stop marking this word as new, in every text of this course. No review card is made.' });
        else if (word.marked) kit.button(actions, 'Not known after all', guard(async () => { await ctx.call('input-mark-known', { readingId, words: [word.text], known: false }); onChanged?.(); await reload(at); }), ps.signal, { variant: 'ghost' });
      }
      kit.button(actions, 'Close', () => close(true), ps.signal, { variant: 'ghost' });
      panel.append(actions, problem);
      panel.querySelector('input')?.focus({ preventScroll: true });
    }
    /** Read the text again after a change, keeping the place; `reopen` ([line, word]) opens that word's panel again. */
    async function reload(reopen) {
      const top = container.scrollTop, value = await ctx.call('input-open', { readingId });
      if (s.aborted) return;
      draw(value); container.scrollTop = top;
      if (reopen) root.querySelector('.cr-reader-lines')?.children[reopen[0]]?.querySelectorAll('.cr-word')[reopen[1]]?.click();
    }

    function draw({ reading, coverage, meta, unglossed }) {
      openPanel?.close(); view.abort(); view = lifetime(s); const vs = view.signal;
      root.replaceChildren();
      const language = reading.language || course.language || '';
      root.append(el('p', 'cr-muted', `${course.title} · ${SOURCE_NAME[reading.source] ?? reading.source}`), el('h2', 'cr-quiz-title', reading.title));
      const grade = fit(coverage.words ? coverage.share : null);
      const info = el('p', 'cr-muted'); root.append(info);
      info.append(`${reading.segments.length} line${reading.segments.length === 1 ? '' : 's'} · ${coverage.words} words`);
      if (grade) info.append(' · ', el('span', grade[1], `${grade[0]} (${percent(coverage.share)} known)`));
      if (meta.listens) info.append(` · heard ${meta.listens} time${meta.listens === 1 ? '' : 's'}`);
      const legend = el('p', 'cr-muted cr-reader-legend'); root.append(legend);
      legend.append(el('span', 'cr-word-new', 'new'), ' ', el('span', 'cr-word-learning', 'learning'), ' ', el('span', 'cr-word-familiar', 'familiar'), ' · known words are left plain · tap a word for its meaning');
      const controls = el('div', 'cr-actions cr-reader-controls'); root.append(controls);
      const hasMeaning = reading.segments.some(x => x.meaning), hasReading = reading.segments.some(x => x.reading);
      const lines = el('div', 'cr-reader-lines'); root.append(lines);
      const sync = () => { lines.classList.toggle('cr-show-meaning', showMeaning); lines.classList.toggle('cr-show-reading', showReading); };
      if (hasMeaning) { const b = kit.button(controls, showMeaning ? 'Hide translations' : 'Show all translations', () => { showMeaning = !showMeaning; b.update({ label: showMeaning ? 'Hide translations' : 'Show all translations' }); sync(); }, vs); }
      if (hasReading) { const b = kit.button(controls, showReading ? 'Hide pronunciation' : 'Show pronunciation', () => { showReading = !showReading; b.update({ label: showReading ? 'Hide pronunciation' : 'Show pronunciation' }); sync(); }, vs); }
      lines.classList.toggle('cr-plain', plain);
      const marks = kit.button(controls, plain ? 'Show colours' : 'Hide colours', () => { plain = !plain; lines.classList.toggle('cr-plain', plain); marks.update({ label: plain ? 'Show colours' : 'Hide colours' }); }, vs, { variant: 'ghost' });
      if (unglossed) {
        const look = kit.button(controls, `Look up ${unglossed} new word${unglossed === 1 ? '' : 's'}`, safe(async () => {
          look.update({ label: 'Looking up…', disabled: true });
          try { await ctx.call('input-lookup', { readingId }); await reload(); } finally { if (!vs.aborted) look.update({ label: `Look up ${unglossed} new word${unglossed === 1 ? '' : 's'}`, disabled: false }); }
        }), vs, { title: 'Ask your planning model for the meaning of every new word in this text (one model call, up to 60 words)' });
      }
      // The whole text aloud, line by line: for hearing the same short text many times.
      if (speech.enabled()) {
        // One run at a time, across redraws: a redraw or another Play button ends it.
        const all = kit.button(controls, 'Listen to all', safe(async () => {
          if (listening) { listening.stopped = true; speech.stop(); return; }
          const run = listening = { stopped: false }, began = Date.now(); all.update({ label: 'Stop' });
          let whole = true;
          try {
            for (const [i, segment] of reading.segments.entries()) {
              if (run.stopped || vs.aborted) { whole = false; break; }
              const row = lines.children[i]; row?.classList.add('cr-line-playing'); row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              let ended; try { ended = await speech.speak(segment.target, language); } finally { row?.classList.remove('cr-line-playing'); }
              if (ended === false) { whole = false; break; }
            }
            whole = whole && !run.stopped && !vs.aborted;
            try { await ctx.call('input-progress', { readingId, seconds: 0, listenSeconds: Math.round((Date.now() - began) / 1000), ...(whole ? { listened: true } : {}) }); if (whole) { meta.listens = (meta.listens || 0) + 1; onChanged?.(); } } catch { /* counting is a convenience */ }
          } finally { if (listening === run) listening = null; if (!vs.aborted) all.update({ label: 'Listen to all' }); }
        }), vs, { title: 'Play every line in turn' });
        vs.addEventListener('abort', () => { if (listening) { listening.stopped = true; speech.stop(); } }, { once: true });
      }
      if (reading.url) { const link = Object.assign(el('a', 'cr-link', 'Open the source'), { href: reading.url, target: '_blank', rel: 'noreferrer noopener' }); controls.append(link); }

      for (const [lineIndex, segment] of reading.segments.entries()) {
        const row = el('div', `cr-reader-line${openLines.has(lineIndex) ? ' cr-line-open' : ''}`); lines.append(row);
        let wordIndex = 0;
        const head = el('div', 'cr-reader-head'); row.append(head);
        if (segment.ref || segment.speaker) head.append(el('span', 'cr-reader-ref', segment.speaker ?? segment.ref));
        const target = el('p', 'cr-reader-target'); target.dir = 'auto'; if (language) target.lang = language;
        (segment.words ?? [{ text: segment.target, known: true }]).forEach((word, i) => {
          if (i) target.append(' ');
          if (!word.key) { target.append(word.text); return; }
          const span = el('span', `cr-word cr-word-${word.status}`, word.text), at = [lineIndex, wordIndex++];
          span.tabIndex = 0; span.setAttribute('role', 'button'); span.setAttribute('aria-expanded', 'false');
          span.title = word.item ? `${word.item.meaning}${word.item.reading ? ` (${word.item.reading})` : ''}` : word.gloss ? `${word.gloss.meaning}${word.gloss.reading ? ` (${word.gloss.reading})` : ''}` : STATUS[word.status];
          const toggle = () => { if (span.classList.contains('cr-word-open')) openPanel?.close(); else wordPanel(row, span, word, segment, language, at); };
          span.addEventListener('click', toggle, { signal: vs });
          span.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }, { signal: vs });
          target.append(span);
        });
        row.append(target);
        if (segment.reading) row.append(el('p', 'cr-reader-reading', segment.reading));
        if (segment.meaning) {
          const meaning = el('p', 'cr-reader-meaning', segment.meaning); row.append(meaning);
          const reveal = el('button', 'cr-reader-reveal', 'Translation'); reveal.type = 'button';
          reveal.addEventListener('click', () => { if (row.classList.toggle('cr-line-open')) openLines.add(lineIndex); else openLines.delete(lineIndex); }, { signal: vs });
          head.append(reveal);
        }
        if (speech.enabled()) speech.playButton(head, kit, () => ({ text: segment.target, language }), vs, { label: 'Play' });
      }

      if (reading.newWords?.length) {
        root.append(el('h3', 'cr-subheading', 'New words in this text'));
        const list = el('ul', 'cr-targets'); root.append(list);
        for (const word of reading.newWords) { const item = el('li'); item.append(Object.assign(el('span', 'cr-input-target', word.term), { dir: 'auto' }), ` ${word.reading ? `(${word.reading}) ` : ''}— ${word.meaning}`); list.append(item); }
        const row = el('div', 'cr-actions'); root.append(row);
        kit.button(row, 'Keep all for review', safe(async () => {
          for (const word of reading.newWords) await ctx.call('add-item', { courseId: course.id, item: { kind: 'vocab', prompt: word.meaning, answer: word.term, fields: { term: word.term, meaning: word.meaning, ...(word.reading ? { reading: word.reading } : {}), ...(language ? { language } : {}) } } });
          onChanged?.(); await reload();
        }), vs);
      }
      if (reading.questions?.length) {
        root.append(el('h3', 'cr-subheading', 'Did you follow it?'));
        for (const [i, q] of reading.questions.entries()) {
          const block = el('details', 'cr-reader-question'); root.append(block);
          block.append(el('summary', '', `${i + 1}. ${q.question}`), el('p', '', q.answer));
        }
      }
      if (reading.attribution) root.append(el('p', 'cr-muted cr-reader-credit', reading.attribution));
      root.append(trouble);
      const foot = el('div', 'cr-actions'); root.append(foot);
      const done = kit.button(foot, meta.finishedAt ? 'Read ✓ (mark as unread)' : 'I have read this', safe(async () => {
        const finished = !meta.finishedAt; await report(finished); reported = true; meta.finishedAt = finished ? Date.now() : null;
        done.update({ label: finished ? 'Read ✓ (mark as unread)' : 'I have read this' });
      }), vs, { variant: 'default' });
      if (reading.source === 'sefaria' && reading.next) kit.button(foot, `Next: ${reading.next}`, safe(async () => {
        const { reading: next } = await ctx.call('input-preview', { courseId: course.id, source: 'sefaria', ref: reading.next });
        const saved = await ctx.call('input-save', { courseId: course.id, unitId: reading.unitId ?? null, reading: next });
        onChanged?.(); handle?.dispose(); openReader({ ctx, kit, speech, course, readingId: saved.readingId, signal, onChanged });
      }), vs);
      sync();
    }

    ctx.call('input-open', { readingId }).then(value => { if (!s.aborted) draw(value); }).catch(cause => { if (!s.aborted) root.replaceChildren(Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); });
    return () => { if (!reported || counted || started) void report().catch(() => {}); scope.abort(); root.remove(); };
  } }, { signal });
  return handle;
}
