'use strict';
// Reading and listening practice ("input"): a per-course library of texts at
// the learner's level. A text comes from an open source (sources.cjs), is
// written for the learner by a worker from the words they already hold, or is
// pasted in. Each is stored as one file; the main snapshot keeps only an index.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWrite } = require('./atomic.cjs');
const sources = require('./sources.cjs');
const trainer = require('./trainer.cjs');

const fail = (message) => { throw new Error(message); };
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const clip = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const required = (value, label, max) => { const text = String(value ?? '').trim(); if (!text) fail(`${label} is required.`); if (text.length > max) fail(`${label} is too long (at most ${max} characters).`); return text; };

// ── model prompts ─────────────────────────────────────────────────────────
const passageInstructions = `You write a short reading passage for one language learner, for comprehensible-input practice: something they can read with understanding because almost all of it is language they already hold.

You are given the course (goal, language, level, learner profile), where they are in it, and the words and patterns they have been taught.

Write the passage:
- 8 to 14 sentences forming one connected text: a small story, a scene or a dialogue with named speakers. Not a list of example sentences. It should be worth reading: something happens, or someone wants something.
- At least nine words in ten must come from the taught material or be transparent from it (names, numbers, obvious cognates). Introduce at most the number of new words asked for, each used at least twice, in a context that makes its meaning guessable.
- Use only grammar the taught patterns cover. Shorter sentences for lower levels.
- Write the language exactly as this course teaches it (dialect, register, spelling conventions in the teaching notes). If you are not sure a form is right for this dialect, choose another you are sure of.
- One segment per sentence or dialogue turn. \`target\` is the sentence in its own script. \`reading\` is a transliteration in the course's scheme when the script is not Latin. \`meaning\` is a natural translation into the learner's language.
- \`newWords\`: every word in the passage that is not in the taught material, with reading and meaning.
- \`questions\`: three or four comprehension questions about what happens, asked in the learner's language, each with a short model answer. They test understanding of the text, not grammar terms.
- \`title\`: a short title in the learner's language.

Finish by calling submit_result. Plain text is not a result.`;
const passageSchema = {
  type: 'object', additionalProperties: false, required: ['title', 'segments', 'questions'], properties: {
    title: { type: 'string', minLength: 1, maxLength: 120 },
    segments: { type: 'array', minItems: 4, maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['target', 'meaning'], properties: {
      speaker: { type: 'string', maxLength: 40 }, target: { type: 'string', minLength: 1, maxLength: 600 }, reading: { type: 'string', maxLength: 800 }, meaning: { type: 'string', minLength: 1, maxLength: 800 },
    } } },
    newWords: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['term', 'meaning'], properties: {
      term: { type: 'string', minLength: 1, maxLength: 120 }, reading: { type: 'string', maxLength: 160 }, meaning: { type: 'string', minLength: 1, maxLength: 300 },
    } } },
    questions: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'object', additionalProperties: false, required: ['question', 'answer'], properties: {
      question: { type: 'string', minLength: 1, maxLength: 400 }, answer: { type: 'string', minLength: 1, maxLength: 600 },
    } } },
  },
};
const glossInstructions = `You prepare a text in a foreign language for a learner to read. You are given the text already split into numbered segments, its language, and the learner's language.

For every segment return a natural translation into the learner's language (\`meaning\`) and, when the script is not Latin, a transliteration (\`reading\`). Return exactly one entry per segment, with the same numbers, in order. Translate what the text says; do not summarise, correct or omit. If a segment is not in the stated language (a date, a heading in another language), translate it as it stands.

Finish by calling submit_result. Plain text is not a result.`;
const glossSchema = {
  type: 'object', additionalProperties: false, required: ['segments'], properties: {
    segments: { type: 'array', minItems: 1, maxItems: sources.MAX_SEGMENTS, items: { type: 'object', additionalProperties: false, required: ['n', 'meaning'], properties: {
      n: { type: 'integer', minimum: 1 }, meaning: { type: 'string', minLength: 1, maxLength: 1200 }, reading: { type: 'string', maxLength: 1200 },
    } } },
  },
};

// ── pure helpers ──────────────────────────────────────────────────────────
/** Split pasted prose into reading segments: lines first, then sentences within long lines. */
function splitText(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    if (line.length <= 220) { out.push(line); continue; }
    const parts = line.match(/[^.!?؟۔։…:]+[.!?؟۔։…:]*["»”’)\]]*\s*/gu) ?? [line];
    let current = '';
    for (const part of parts) {
      if (current && (current + part).length > 220) { out.push(current.trim()); current = part; } else current += part;
    }
    if (current.trim()) out.push(current.trim());
  }
  return out;
}
function cleanSegment(raw, index) {
  if (!raw || typeof raw !== 'object') fail(`Segment ${index + 1} is not valid.`);
  const target = clip(raw.target, 1200);
  if (!target) fail(`Segment ${index + 1} has no text.`);
  const segment = { target };
  for (const key of ['ref', 'speaker']) if (typeof raw[key] === 'string' && raw[key].trim()) segment[key] = clip(raw[key], 80);
  for (const key of ['reading', 'meaning']) if (typeof raw[key] === 'string' && raw[key].trim()) segment[key] = clip(raw[key], 1600);
  return segment;
}
/** What the learner holds in a course, as normalised words: every word of every item they have seen. */
function knownWords(state, courseId) {
  const known = new Set();
  for (const item of Object.values(state.items)) {
    if (item.courseId !== courseId || item.suspended || item.schedule?.state === 0) continue;
    for (const text of [item.fields?.term, item.kind === 'vocab' || item.kind === 'pattern' ? item.answer : null, item.fields?.example]) for (const word of sources.tokens(text)) known.add(word);
  }
  // Words ticked off as known in the reader, without a review card.
  for (const word of state.wordMarks?.[courseId]?.known ?? []) known.add(word);
  return known;
}
/** A passage written for the learner is taught material except for the words it declares as new. */
function ownWords(reading, known) {
  if (reading.source !== 'generated') return known;
  const fresh = new Set((reading.newWords ?? []).flatMap(word => sources.tokens(word.term)));
  const all = new Set(known);
  for (const segment of reading.segments) for (const word of sources.tokens(segment.target)) if (!sources.holds(word, fresh)) all.add(word);
  return all;
}
/** A word as written, and without the particles Arabic and Hebrew attach to it. */
function variants(word) {
  const out = [word]; let rest = word;
  for (let i = 0; i < 2; i++) {
    const stripped = sources.stripParticle(rest);
    if (!stripped) break;
    out.push(stripped); rest = stripped;
  }
  return out;
}
/** Single words of the course's review list, by their comparable form. */
function wordItems(state, courseId) {
  const map = new Map();
  for (const item of Object.values(state.items)) {
    if (item.courseId !== courseId || item.suspended || item.kind !== 'vocab' || item.sentence || !item.fields?.term) continue;
    const parts = sources.tokens(item.fields.term);
    if (parts.length === 1 && !map.has(parts[0])) map.set(parts[0], item);
  }
  return map;
}
const lookupInstructions = `You gloss words for a language learner who is reading a text. You get the text's language, some of its lines for context, and a numbered list of words exactly as written in the text.
For each word return: "n" (its number), "meaning" (a short English gloss of what it means in this text, at most 8 words; for a word with an attached particle, article or ending, gloss the whole form, e.g. "and the house"), "reading" (a plain Latin transliteration if the language is not written in Latin script, otherwise omit), and "base" (the dictionary form, only if it differs from the word as written).
Return only JSON: {"words":[{"n":1,"meaning":"…","reading":"…","base":"…"}]}. No commentary.`;
const textOf = message => (Array.isArray(message?.content) ? message.content.filter(part => part.type === 'text').map(part => part.text).join('') : String(message?.content ?? '')).trim();
const MAX_LOOKUP = 60;
const share = (reading, known) => sources.coverage(reading.segments.map(s => s.target).join(' '), ownWords(reading, known));

function createInput({ ctx, store, change, register, notify, alive, resolveModel, domain, isDisposed, observers }) {
  const directory = path.join(ctx.dataDirectory, 'readings');
  const fetchers = sources.createSources({ signal: ctx.signal, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  const file = (id) => { if (!/^rd_[a-z0-9]+$/i.test(String(id))) fail('Unknown reading.'); return path.join(directory, `${id}.json`); };
  const index = (state) => state.readings ?? {};
  const course = (state, id) => domain.course(state, id);
  const meta = (state, id) => (Object.hasOwn(index(state), id) ? index(state)[id] : fail('That reading no longer exists.'));
  function load(id) {
    try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); }
    catch { fail('That reading could not be opened. Delete it and add it again.'); }
  }
  /** Words held in a course: review items the learner has seen, plus every word of the texts they marked as read. */
  function heldWords(state, courseId) {
    const known = knownWords(state, courseId);
    for (const m of Object.values(index(state))) {
      if (m.courseId !== courseId || !m.finishedAt) continue;
      try { for (const segment of load(m.id).segments) for (const word of sources.tokens(segment.target)) known.add(word); } catch { /* a missing file adds nothing */ }
    }
    return known;
  }
  /** Store a reading and index it. `reading` is in the shape the sources return. */
  function save(courseId, unitId, reading, extra = {}) {
    const c = course(store.get(), courseId);
    const segments = (Array.isArray(reading.segments) ? reading.segments : fail('A reading needs text.')).map(cleanSegment);
    if (!segments.length) fail('A reading needs text.');
    if (segments.length > sources.MAX_SEGMENTS) fail(`A reading can hold at most ${sources.MAX_SEGMENTS} segments. Add it in parts.`);
    const id = `rd_${randomUUID().replace(/-/g, '').slice(0, 16)}`, now = Date.now();
    const record = {
      id, courseId: c.id, unitId: unitId ?? null, source: reading.source, title: clip(reading.title, 160) || 'Untitled', ref: reading.ref ? clip(reading.ref, 120) : null, url: typeof reading.url === 'string' ? reading.url.slice(0, 500) : null,
      language: reading.language || c.language || null, attribution: reading.attribution ? clip(reading.attribution, 600) : null, machine: reading.machine === true,
      next: typeof reading.next === 'string' ? reading.next : null, segments,
      ...(Array.isArray(reading.questions) && reading.questions.length ? { questions: reading.questions.slice(0, 8).map(q => ({ question: clip(q.question, 400), answer: clip(q.answer, 600) })) } : {}),
      ...(Array.isArray(reading.newWords) && reading.newWords.length ? { newWords: reading.newWords.slice(0, 20).map(w => ({ term: clip(w.term, 120), ...(w.reading ? { reading: clip(w.reading, 160) } : {}), meaning: clip(w.meaning, 300) })) } : {}),
      createdAt: now,
    };
    fs.mkdirSync(directory, { recursive: true });
    atomicWrite(file(id), JSON.stringify(record));
    const measured = share(record, heldWords(store.get(), c.id));
    change(s => {
      s.readings ??= {};
      s.readings[id] = { id, courseId: c.id, unitId: record.unitId, source: record.source, title: record.title, ref: record.ref, language: record.language, segments: segments.length, words: measured.words, translated: segments.some(x => x.meaning), machine: record.machine, createdAt: now, openedAt: null, finishedAt: null, seconds: 0, ...extra };
    });
    return id;
  }
  function summary(state, m, known) {
    let coverage = null;
    try { const measured = share(load(m.id), known); coverage = measured.words ? measured.share : null; } catch { /* file missing: listed without a figure */ }
    return { ...m, coverage };
  }
  function library(courseId) {
    const state = store.get(), c = course(state, courseId), known = heldWords(state, c.id);
    const readings = Object.values(index(state)).filter(m => m.courseId === c.id).sort((a, b) => b.createdAt - a.createdAt).map(m => summary(state, m, known));
    const jobs = Object.values(state.inputJobs ?? {}).filter(j => j.courseId === c.id).map(j => ({ id: j.id, kind: j.kind, status: j.status, title: j.title ?? null, error: j.error ?? null, activity: activity(j.taskId), startedAt: j.startedAt }));
    return {
      courseId: c.id, title: c.title, language: c.language || null, level: c.level ?? null, levels: LEVELS, sources: sources.sourcesFor(c.language), knownWords: known.size,
      readings, jobs, seconds: readings.reduce((sum, r) => sum + (r.seconds || 0), 0), finished: readings.filter(r => r.finishedAt).length,
      wordsRead: readings.filter(r => r.finishedAt).reduce((sum, r) => sum + (r.words || 0), 0), listens: readings.reduce((sum, r) => sum + (r.listens || 0), 0), listenSeconds: readings.reduce((sum, r) => sum + (r.listenSeconds || 0), 0),
    };
  }
  function activity(taskId) { if (!taskId) return null; try { const t = ctx.workers.get(taskId); return t.activity || t.status; } catch { return null; } }
  /** Totals for the course map, without opening any file. */
  function totals(state, courseId) {
    const list = Object.values(index(state)).filter(m => m.courseId === courseId);
    return { readings: list.length, finished: list.filter(m => m.finishedAt).length, seconds: list.reduce((sum, m) => sum + (m.seconds || 0), 0), working: Object.values(state.inputJobs ?? {}).some(j => j.courseId === courseId && j.status === 'working') };
  }

  // ── background jobs: written passages and machine translations ──────────
  function settle(jobId, task) {
    if (isDisposed()) return;
    const job = store.get().inputJobs?.[jobId];
    if (!job || job.status !== 'working') return;
    const failed = (error) => { try { change(s => { const j = s.inputJobs?.[jobId]; if (j) { j.status = 'failed'; j.error = error; delete j.taskId; } }); } catch (cause) { console.error('[courses] could not record a reading job:', cause); } };
    if (task.status !== 'succeeded') {
      failed(`${job.kind === 'passage' ? 'Writing the passage' : 'Translating the text'} ${task.status === 'cancelled' ? 'was cancelled' : task.status === 'interrupted' ? 'was interrupted (the app closed or the plugin was disabled)' : `failed (${task.error?.message || task.error?.code || task.status})`}.`);
      return;
    }
    try {
      if (job.kind === 'passage') {
        const result = task.result;
        save(job.courseId, job.unitId, { source: 'generated', title: result.title, language: job.language, machine: true, segments: result.segments, questions: result.questions, newWords: result.newWords, attribution: 'Written for you by the planning model from the words you have been taught. Check anything that looks off with your teacher.' });
      } else {
        const by = new Map((task.result.segments ?? []).map(x => [x.n, x]));
        const segments = job.draft.segments.map((segment, i) => ({ ...segment, ...(by.get(i + 1)?.meaning ? { meaning: by.get(i + 1).meaning } : {}), ...(by.get(i + 1)?.reading ? { reading: by.get(i + 1).reading } : {}) }));
        save(job.courseId, job.unitId, { ...job.draft, segments, machine: true, attribution: [job.draft.attribution, 'Translation and transliteration by the planning model; not checked.'].filter(Boolean).join(' ') });
      }
      change(s => { delete s.inputJobs[jobId]; });
    } catch (error) { failed(`The result could not be used: ${error.message}`); }
  }
  function watch(jobId, taskId) {
    if (observers.has(taskId)) return;
    let last = '';
    observers.set(taskId, ctx.workers.subscribe(taskId, task => { const current = `${task.status}:${task.turns}:${task.activity}`; if (current !== last) { last = current; notify(); } }));
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (isDisposed()) return;
      settle(jobId, ctx.workers.get(taskId));
      observers.get(taskId)?.(); observers.delete(taskId);
    }).catch(error => { if (!isDisposed()) console.error('[courses] worker wait failed:', error); });
  }
  async function start(kind, job, prompt) {
    alive();
    const model = await resolveModel(store.get().settings);
    const id = `ij_${randomUUID().replace(/-/g, '').slice(0, 12)}`, requestId = randomUUID();
    change(s => { s.inputJobs ??= {}; s.inputJobs[id] = { id, kind, status: 'working', requestId, startedAt: Date.now(), ...job }; });
    try {
      const task = ctx.workers.start(kind === 'passage' ? 'graded-passage-v1' : 'gloss-text-v1', { requestId, input: { jobId: id }, prompt, model, purpose: 'background', maxTurns: 6, timeoutMs: 900000, options: { timeoutMs: 420000 } });
      change(s => { s.inputJobs[id].taskId = task.id; });
      watch(id, task.id);
    } catch (error) {
      change(s => { const j = s.inputJobs[id]; j.status = 'failed'; j.error = `Could not start: ${error.message}`; });
      throw error;
    }
    return id;
  }
  function reconcile() {
    const tasks = ctx.workers.list();
    for (const job of Object.values(store.get().inputJobs ?? {})) {
      if (job.status !== 'working') continue;
      const task = tasks.find(t => t.requestId === job.requestId);
      if (!task) change(s => { const j = s.inputJobs[job.id]; j.status = 'failed'; j.error = 'This was interrupted before it started.'; });
      else if (TERMINAL.includes(task.status)) settle(job.id, task);
      else watch(job.id, task.id);
    }
  }
  function passagePrompt(state, c, unit, newWords) {
    const items = Object.values(state.items).filter(i => i.courseId === c.id && !i.suspended && i.schedule?.state !== 0).sort((a, b) => b.createdAt - a.createdAt).slice(0, 220);
    const vocab = items.filter(i => i.kind === 'vocab').map(i => `- ${i.fields?.term ?? i.answer}${i.fields?.reading ? ` (${i.fields.reading})` : ''}: ${i.fields?.meaning ?? i.prompt}`);
    const patterns = items.filter(i => i.kind === 'pattern').map(i => `- ${clip(i.prompt, 160)} → ${clip(i.answer, 160)}`);
    const done = [...domain.units(c)].filter(({ unit: u }) => u.lessons.some(l => l.status === 'done')).map(({ unit: u }) => `- ${u.title}: ${u.objectives.join('; ')}`);
    return [
      `Course: ${c.title}`, `Goal: ${c.goal}`, `Language to write in: ${c.language || 'the language this course teaches'}`,
      `Level: ${c.level ?? 'not set; judge it from the taught material'}`, `New words allowed: at most ${newWords}`,
      unit ? `The learner is in the unit “${unit.title}” (${unit.objectives.join('; ')}). Lean on its material.` : null,
      c.profile ? `### Learner profile\n${c.profile}` : null, c.teachingNotes ? `### Teaching notes (conventions to follow)\n${c.teachingNotes}` : null,
      done.length ? `### Units taught so far\n${done.join('\n')}` : null,
      `### Words taught (${vocab.length})\n${vocab.join('\n') || '(none recorded yet: keep the passage to the most basic words of the language and the unit objectives above)'}`,
      patterns.length ? `### Patterns taught\n${patterns.join('\n')}` : null,
    ].filter(Boolean).join('\n\n');
  }
  ctx.cleanup(ctx.workers.register({ id: 'graded-passage-v1', instructions: passageInstructions, resultSchema: passageSchema, validateResult: result => { if (!result || !Array.isArray(result.segments)) fail('Return a title, segments and questions.'); result.segments.forEach(cleanSegment); } }));
  ctx.cleanup(ctx.workers.register({ id: 'gloss-text-v1', instructions: glossInstructions, resultSchema: glossSchema, validateResult: result => { if (!result || !Array.isArray(result.segments) || !result.segments.length) fail('Return one entry per segment.'); } }));
  reconcile();

  // ── operations ──────────────────────────────────────────────────────────
  register('input-library', input => library(input.courseId));
  register('input-set-level', input => {
    const level = input.level === null || input.level === '' ? null : LEVELS.includes(input.level) ? input.level : fail('Choose a level from A1 to C2.');
    change(s => { course(s, input.courseId).level = level; });
    return library(input.courseId);
  });
  register('input-set-language', input => {
    const tag = domain.languageTag(input.language, 'Language');
    change(s => { course(s, input.courseId).language = tag; });
    return library(input.courseId);
  });
  /** Fetch from an open source without saving, so the learner sees what they would add and how much of it they know. */
  register('input-preview', async input => {
    const state = store.get(), c = course(state, input.courseId), known = heldWords(state, c.id);
    if (input.source === 'sefaria') { const reading = await fetchers.sefaria(input.ref, { cantillation: input.cantillation === true }); return { reading, coverage: share(reading, known) }; }
    if (input.source === 'quran') { const reading = await fetchers.quran(input.ref); return { reading, coverage: share(reading, known) }; }
    if (input.source === 'tatoeba') {
      const max = Number.isInteger(input.maxWords) ? Math.min(Math.max(input.maxWords, 2), 40) : 10;
      const found = await fetchers.tatoeba({ language: c.language, query: typeof input.query === 'string' ? input.query : '', minWords: Math.min(3, max), maxWords: max, limit: 100 });
      // Most-known first: those are the sentences that can be read, with the unknown words standing out.
      const sentences = found.sentences.map(sentence => ({ ...sentence, coverage: sources.coverage(sentence.target, known) })).sort((a, b) => b.coverage.share - a.coverage.share || a.coverage.words - b.coverage.words);
      return { sentences: sentences.map(s => ({ ref: s.ref, target: s.target, meaning: s.meaning, share: s.coverage.share, words: s.coverage.words })), total: found.total, code: found.code };
    }
    if (input.source === 'page') return { page: await fetchers.page(input.url) };
    fail('Unknown source.');
  });
  register('input-names', input => fetchers.sefariaNames(input.query));
  register('input-save', input => {
    const reading = input.reading;
    if (!reading || typeof reading !== 'object') fail('Nothing to save.');
    if (!['sefaria', 'quran', 'tatoeba', 'pasted', 'page'].includes(reading.source)) fail('Unknown source.');
    const id = save(input.courseId, input.unitId ?? null, reading);
    return { readingId: id, library: library(input.courseId) };
  });
  /** Pasted text (or a web page's text): split here; translation is the learner's own, line for line, or the model's. */
  register('input-paste', async input => {
    const c = course(store.get(), input.courseId);
    const title = required(input.title, 'A title', 160), lines = splitText(required(input.text, 'The text', 40000));
    if (lines.length > sources.MAX_SEGMENTS) fail(`That is ${lines.length} segments; a reading holds at most ${sources.MAX_SEGMENTS}. Add it in parts.`);
    const own = typeof input.translation === 'string' && input.translation.trim() ? input.translation.split(/\r?\n/).map(l => l.trim()).filter(Boolean) : null;
    if (own && own.length !== lines.length) fail(`The translation has ${own.length} lines but the text has ${lines.length} segments. Put one line of translation per line of text, or leave the translation empty.`);
    const draft = {
      source: input.url ? 'page' : 'pasted', title, url: typeof input.url === 'string' ? input.url : null, language: c.language || null,
      attribution: input.url ? `Imported from ${(() => { try { return new URL(input.url).hostname; } catch { return 'a web page'; } })()} for personal study.` : null,
      segments: lines.map((target, i) => ({ target, ...(own ? { meaning: own[i] } : {}) })),
    };
    if (own || input.translate !== true) return { readingId: save(c.id, input.unitId ?? null, draft), library: library(c.id) };
    const prompt = [`Language of the text: ${c.language || 'see the text'}`, `Learner's language: English`, c.teachingNotes ? `Transliteration conventions:\n${c.teachingNotes}` : null, '### Segments', ...lines.map((line, i) => `${i + 1}. ${line}`)].filter(Boolean).join('\n');
    const jobId = await start('gloss', { courseId: c.id, unitId: input.unitId ?? null, title, draft }, prompt);
    return { jobId, library: library(c.id) };
  });
  register('input-generate', async input => {
    const state = store.get(), c = course(state, input.courseId);
    const unit = input.unitId ? domain.locateUnit(state, input.unitId).unit : null;
    const newWords = Number.isInteger(input.newWords) ? Math.min(Math.max(input.newWords, 0), 8) : 4;
    const jobId = await start('passage', { courseId: c.id, unitId: unit?.id ?? null, title: unit ? `Passage for “${clip(unit.title, 60)}”` : 'Passage', language: c.language || null }, passagePrompt(state, c, unit, newWords));
    return { jobId, library: library(c.id) };
  });
  register('input-dismiss-job', input => { change(s => { const j = s.inputJobs?.[input.jobId]; if (j && j.status !== 'working') delete s.inputJobs[input.jobId]; }); return library(input.courseId); });
  register('input-open', input => {
    const state = store.get(), m = meta(state, input.readingId), reading = load(m.id), known = ownWords(reading, heldWords(state, m.courseId));
    if (!m.openedAt) change(s => { s.readings[m.id].openedAt = Date.now(); });
    // Each word carries where the learner stands with it, so the reader can colour it:
    // new (never met), learning or familiar (in the review list), known (held, or ticked off as known).
    const items = wordItems(state, m.courseId), marked = new Set(state.wordMarks?.[m.courseId]?.known ?? []), glossary = reading.glossary ?? {};
    const words = (target) => target.split(/\s+/).filter(Boolean).map(text => {
      const parts = sources.tokens(text);
      if (!parts.length) return { text, status: 'known', known: true };
      const key = parts.join(' ');
      const item = parts.length === 1 ? variants(parts[0]).map(v => items.get(v)).find(Boolean) : null;
      const held = parts.every(part => sources.holds(part, known));
      const stage = item ? trainer.stageOf(item) : null;
      const status = item ? (stage === 'known' ? 'known' : stage === 'familiar' ? 'familiar' : 'learning') : held ? 'known' : 'new';
      return {
        text, key, status, known: status !== 'new',
        ...(item ? { item: { id: item.id, term: item.fields.term, meaning: item.fields.meaning ?? item.prompt, reading: item.fields.reading ?? null, form: item.fields.form ?? null, stage } } : {}),
        ...(Object.hasOwn(glossary, key) ? { gloss: glossary[key] } : {}),
        ...(!item && parts.some(part => marked.has(part) || variants(part).some(v => marked.has(v))) ? { marked: true } : {}),
      };
    });
    const segments = reading.segments.map(segment => ({ ...segment, unknown: sources.coverage(segment.target, known).unknown, words: words(segment.target) }));
    const fresh = new Set(segments.flatMap(segment => segment.words.filter(w => w.status === 'new' && !w.gloss).map(w => w.key)));
    return { reading: { ...reading, glossary: undefined, segments }, coverage: share(reading, known), meta: store.get().readings[m.id], unglossed: fresh.size };
  });
  // "I know this": the word stops being marked as new, here and in every other text of the course. No review card is made.
  register('input-mark-known', input => {
    const m = meta(store.get(), input.readingId);
    const words = (Array.isArray(input.words) ? input.words : []).flatMap(text => sources.tokens(text)).slice(0, 400);
    if (!words.length) fail('No word given.');
    change(s => {
      s.wordMarks ??= {}; const mark = (s.wordMarks[m.courseId] ??= { known: [] }), set = new Set(mark.known);
      for (const word of words) { if (input.known === false) set.delete(word); else set.add(word); }
      mark.known = [...set].slice(-20000);
    }, m.courseId);
    return { ok: true };
  });
  // Meanings for the new words of a text, from one call to the planning model; kept with the text.
  register('input-lookup', async input => {
    const state = store.get(), m = meta(state, input.readingId), reading = load(m.id), known = ownWords(reading, heldWords(state, m.courseId));
    if (typeof ctx.inference?.complete !== 'function') fail('Looking words up needs a model, which this version of the app does not offer to plugins.');
    const glossary = reading.glossary ?? {}, wanted = [], lines = new Map(), found = {};
    const asked = Array.isArray(input.words) && input.words.length ? new Set(input.words.map(text => sources.tokens(text).join(' ')).filter(Boolean)) : null;
    for (const segment of reading.segments) for (const text of segment.target.split(/\s+/).filter(Boolean)) {
      const parts = sources.tokens(text), key = parts.join(' ');
      if (!key || Object.hasOwn(glossary, key) || lines.has(key)) continue;
      if (asked ? !asked.has(key) : parts.every(part => sources.holds(part, known))) continue;
      if (wanted.length >= MAX_LOOKUP) break;
      wanted.push({ key, text: text.replace(/^[\s.,;:!?"'«»“”()\[\]،؛؟־׃]+|[\s.,;:!?"'«»“”()\[\]،؛؟׃]+$/gu, '') || text }); lines.set(key, segment.target);
    }
    if (!wanted.length) return { added: 0, left: 0 };
    const model = await resolveModel(state.settings);
    const context = [...new Set(lines.values())].slice(0, 40).map(line => `- ${clip(line, 400)}`).join('\n');
    const content = `Language: ${reading.language || 'unknown'}\n\nLines from the text:\n${context}\n\nWords:\n${wanted.map((w, i) => `${i + 1}. ${w.text}`).join('\n')}`;
    const reply = await ctx.inference.complete({ model, context: { systemPrompt: lookupInstructions, messages: [{ role: 'user', content, timestamp: Date.now() }] }, purpose: 'user', options: { maxTokens: 4000, timeoutMs: 120000 }, signal: ctx.signal });
    if (reply?.stopReason === 'error' || reply?.stopReason === 'aborted') fail(`The model did not answer${reply.errorMessage ? `: ${reply.errorMessage}` : '.'}`);
    let parsed; try { parsed = JSON.parse((/\{[\s\S]*\}/.exec(textOf(reply)) ?? [''])[0]); } catch { parsed = null; }
    if (!parsed || !Array.isArray(parsed.words)) fail('The model returned something that is not a word list. Try again.');
    let added = 0;
    for (const entry of parsed.words) {
      const w = wanted[Number(entry?.n) - 1];
      if (!w || typeof entry.meaning !== 'string' || !entry.meaning.trim()) continue;
      found[w.key] = { meaning: clip(entry.meaning, 120), ...(typeof entry.reading === 'string' && entry.reading.trim() ? { reading: clip(entry.reading, 80) } : {}), ...(typeof entry.base === 'string' && entry.base.trim() ? { base: clip(entry.base, 80) } : {}) };
      added++;
    }
    if (!added) fail('The model gave no meanings. Try again.');
    meta(store.get(), m.id); // the text may have been deleted while the model was working
    // Read again before writing: another look-up may have finished while this one waited for the model.
    const latest = load(m.id);
    atomicWrite(file(m.id), JSON.stringify({ ...latest, glossary: { ...(latest.glossary ?? {}), ...found } }));
    return { added, left: Math.max(0, wanted.length - added) };
  });
  register('input-progress', input => {
    const seconds = Number.isFinite(input.seconds) ? Math.min(Math.max(Math.round(input.seconds), 0), 3600) : 0;
    meta(store.get(), input.readingId);
    const heard = Number.isFinite(input.listenSeconds) ? Math.min(Math.max(Math.round(input.listenSeconds), 0), 3600) : 0;
    change(s => { const m = s.readings[input.readingId]; m.seconds = (m.seconds || 0) + seconds; if (input.listened === true) m.listens = (m.listens || 0) + 1; if (heard) m.listenSeconds = (m.listenSeconds || 0) + heard; if (input.finished === true) m.finishedAt = Date.now(); else if (input.finished === false) m.finishedAt = null; }, store.get().readings[input.readingId].courseId);
    return store.get().readings[input.readingId];
  });
  register('input-delete', input => {
    const m = meta(store.get(), input.readingId);
    change(s => { delete s.readings[m.id]; });
    try { fs.rmSync(file(m.id), { force: true }); } catch { /* the index entry is gone; a stray file is harmless */ }
    return library(m.courseId);
  });

  return {
    totals,
    /** A deleted course takes its readings with it. */
    removeCourse(courseId) {
      const ids = Object.values(index(store.get())).filter(m => m.courseId === courseId).map(m => m.id);
      for (const job of Object.values(store.get().inputJobs ?? {})) if (job.courseId === courseId && job.taskId && job.status === 'working') { try { ctx.workers.cancel(job.taskId); } catch { /* already finished */ } }
      return { apply(s) { for (const id of ids) delete s.readings?.[id]; if (s.wordMarks) delete s.wordMarks[courseId]; for (const job of Object.values(s.inputJobs ?? {})) if (job.courseId === courseId) delete s.inputJobs[job.id]; }, cleanup() { for (const id of ids) { try { fs.rmSync(file(id), { force: true }); } catch { /* stray file */ } } } };
    },
  };
}

module.exports = { createInput, splitText, knownWords, LEVELS, passageSchema, glossSchema };
