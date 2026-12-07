'use strict';
// Vocabulary that lessons build up by themselves. Every bracketed block of a
// `sentence` fence the teacher wrote is a word the learner has just met with
// its meaning, so it is collected into the lesson's review items without the
// teacher having to list it. This file also answers "how well do I know these
// words": a stage and a memory strength per item, and what comes back when.
const { randomUUID } = require('node:crypto');
const scheduler = require('./scheduler.cjs');
const trainer = require('./trainer.cjs');
const { batch } = require('./batch.cjs');

const DAY = 86400000;
const MAX_PER_LESSON = 60, MAX_SENTENCES = 30;
const COLLECT_VERSION = 2; // 2: whole sentences are collected as well
const EDGE = /^[\s.,;:!?؟،«»"“”()…\-–—]+|[\s.,;:!?؟،«»"“”()…\-–—]+$/gu;
const tidy = (value) => String(value ?? '').replace(EDGE, '').replace(/\s+/g, ' ').trim();
const hasLetter = (value) => /\p{L}/u.test(value);

function blocks(line) {
  const out = new Map(), pattern = /\[([^\]]+)\](\d{1,2})/g;
  let match;
  while ((match = pattern.exec(line ?? ''))) { const n = Number(match[2]); out.set(n, [...(out.get(n) ?? []), match[1]]); }
  return out;
}
const plain = (line) => String(line ?? '').replace(/\[([^\]]+)\]\d{1,2}/g, '$1').trim();

/** The words of one `sentence` fence: each numbered block that has both a target and a meaning. */
function fenceWords(meta, source) {
  const data = fenceData(source);
  if (!data.target || !data.meaning) return [];
  return blockWords(meta, data);
}
function fenceData(source) {
  const data = {};
  for (const raw of String(source).split(/\r?\n/)) {
    const match = /^\s*(target|reading|meaning|forms|literal|tags)\s*:\s*(.*\S)\s*$/i.exec(raw);
    if (match) data[match[1].toLowerCase()] = match[2].slice(0, 600);
  }
  return data;
}
/** A whole model sentence as one review entry: asked as a sentence, answered as a sentence. */
function fenceSentence(meta, source) {
  const data = fenceData(source);
  if (!data.target || !data.meaning || blocks(data.target).size < 2) return null;
  const language = /(?:^|\s)lang(?:uage)?=["']?([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/.exec(meta ?? '')?.[1];
  const term = plain(data.target), meaning = plain(data.meaning);
  if (!hasLetter(term) || !hasLetter(meaning)) return null;
  return {
    fields: { term, meaning, ...(data.reading ? { reading: plain(data.reading) } : {}), ...(data.literal ? { literal: data.literal } : {}), ...(data.tags ? { form: data.tags.slice(0, 80) } : {}), ...(language ? { language } : {}) },
    sentence: Object.fromEntries(['target', 'reading', 'meaning', 'literal', 'forms', 'tags'].filter(key => data[key]).map(key => [key, data[key]])),
  };
}
function blockWords(meta, data) {
  const language = /(?:^|\s)lang(?:uage)?=["']?([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/.exec(meta ?? '')?.[1];
  const target = blocks(data.target), meaning = blocks(data.meaning), reading = blocks(data.reading);
  // forms: 2 = you, masc. sing.; 4 = plural
  const forms = new Map();
  for (const part of String(data.forms ?? '').split(';')) { const m = /^\s*(\d{1,2})\s*[=:]\s*(.*\S)\s*$/.exec(part); if (m) forms.set(Number(m[1]), m[2].slice(0, 60)); }
  const words = [];
  for (const [n, parts] of target) {
    const term = tidy(parts.join(' … ')), gloss = tidy((meaning.get(n) ?? []).join(' … '));
    if (!term || !gloss || !hasLetter(term) || !hasLetter(gloss) || term.length > 80 || gloss.length > 160) continue;
    const spoken = tidy((reading.get(n) ?? []).join(' … '));
    const whole = target.size > 1;
    words.push({
      term, meaning: gloss, ...(spoken ? { reading: spoken } : {}), ...(forms.has(n) ? { form: forms.get(n) } : {}), ...(language ? { language } : {}),
      // The sentence it came from is its example, unless the word is the whole sentence.
      ...(whole ? { example: plain(data.target).slice(0, 600), exampleMeaning: plain(data.meaning).slice(0, 600), ...(data.reading ? { exampleReading: plain(data.reading).slice(0, 600) } : {}) } : {}),
    });
  }
  return words;
}
/** Every string a session record's assistant turns contain: prose and tool arguments alike. */
function assistantStrings(record) {
  const out = [];
  const walk = (value, depth) => {
    if (typeof value === 'string') { if (value.includes('```')) out.push(value); return; }
    if (!value || typeof value !== 'object' || depth > 8) return;
    for (const child of Array.isArray(value) ? value : Object.values(value)) walk(child, depth + 1);
  };
  for (const m of record?.messages ?? []) if (m?.role === 'assistant') walk(m.content, 0);
  return out;
}
/** Whole sentences shown in a session, model sentences and build prompts alike, in order. */
function sentencesInRecord(record) {
  const found = [];
  for (const text of assistantStrings(record)) {
    const fence = /```sentence([^\n]*)\n([\s\S]*?)```/g;
    let match;
    while ((match = fence.exec(text))) {
      const entry = fenceSentence(match[1], match[2]);
      if (entry && !found.some(other => trainer.sameWord(other, entry))) found.push(entry);
    }
  }
  return found;
}
/** Words taught in a session, in the order they first appeared. */
function wordsInRecord(record) {
  const words = [];
  for (const text of assistantStrings(record)) {
    const fence = /```sentence([^\n]*)\n([\s\S]*?)```/g;
    let match;
    while ((match = fence.exec(text))) for (const word of fenceWords(match[1], match[2])) {
      if (!trainer.duplicateKey({ fields: word }) || words.some(other => trainer.sameWord({ fields: other }, { fields: word }))) continue;
      words.push(word);
    }
  }
  return words;
}

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const TAG_BATCH = 120;
const tagInstructions = `You label vocabulary words with their grammatical form, so that a flashcard showing only the meaning has exactly one right answer. Many languages have several words for one English gloss ("you", "did you cook", "your", "this") that differ by person, gender or number; without a label the learner cannot know which one is asked for.

You get a numbered list of words from one course: the word, its transliteration, its meaning, and usually the sentence it was taught in. For each, return \`form\`: a short English label of what the meaning alone does not show.
Say it the way a learner thinks of it, with these phrases:
- "speaking to a man" / "speaking to a woman" / "speaking to a group": second-person verbs, pronouns, possessives and endings ("you", "your", "did you cook").
- "said by a man" / "said by a woman": forms that change with the speaker's gender ("I live", "I am tired" where the participle or adjective agrees).
- "about a man" / "about a woman" / "about a group": third-person forms and words for people ("she cooked", "friend", "American", "tired").
- "masc." / "fem." / "plural" / "dual": the grammatical gender or number of a thing, and of a noun in a language with grammatical gender.
Combine with commas when more than one applies ("said by a woman, speaking to a man"). Use the example sentence to decide which form this is.
- Add register only when it distinguishes the word: "formal", "informal".
- Return an empty string when the word does not inflect for any of this, or the meaning already says it all (particles, numbers, greetings, whole phrases, "he", "I").
- Do not repeat the meaning, do not explain. At most 60 characters.
Return one entry for every number you were given.`;
const tagSchema = { type: 'object', additionalProperties: false, required: ['forms'], properties: { forms: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'form'], properties: { n: { type: 'integer' }, form: { type: 'string' } } } } } };

function createWords({ ctx, store, change, register, domain, notify = () => {}, resolveModel, observers = new Map(), isDisposed = () => false }) {
  const fail = (message) => { throw new Error(message); };
  const record = (chatId) => { try { return chatId ? ctx.learning.getSession(chatId) : null; } catch { return null; } };

  /** Add the words a lesson's session has taught so far. Returns how many were new. */
  function collect(state, lessonId, now) {
    const { course: c, unit, lesson } = domain.locateLesson(state, lessonId);
    if (c.subject !== 'language' && c.subject !== 'text-study') return 0;
    const session = record(lesson.session?.chatId);
    if (!session) return 0;
    const own = Object.values(state.items).filter(i => i.courseId === c.id);
    const known = own.filter(i => i.kind === 'vocab');
    let room = MAX_PER_LESSON - own.filter(i => i.lessonId === lesson.id && i.source === 'lesson' && !i.sentence).length, added = 0;
    for (const word of wordsInRecord(session)) {
      if (room <= 0) break;
      if (known.some(other => trainer.sameWord(other, { fields: word }))) continue;
      let item;
      try { item = domain.newItem({ courseId: c.id, unitId: unit.id, lessonId: lesson.id, language: c.language }, { kind: 'vocab', prompt: word.meaning, answer: word.term, fields: word }, 'Word', now + added); }
      catch { continue; } // an odd block is not worth failing the lesson for
      item.source = 'lesson';
      state.items[item.id] = item; known.push(item); added++; room--;
    }
    // Whole sentences are reviewed too: the meaning is shown and the sentence is produced, or the other way round.
    let space = MAX_SENTENCES - own.filter(i => i.lessonId === lesson.id && i.source === 'lesson' && i.sentence).length;
    for (const entry of sentencesInRecord(session)) {
      if (space <= 0) break;
      if (known.some(other => trainer.sameWord(other, entry))) continue;
      let item;
      try { item = domain.newItem({ courseId: c.id, unitId: unit.id, lessonId: lesson.id, language: c.language }, { kind: 'vocab', prompt: entry.fields.meaning, answer: entry.fields.term, fields: entry.fields }, 'Sentence', now + added); }
      catch { continue; }
      item.source = 'lesson'; item.sentence = entry.sentence;
      state.items[item.id] = item; known.push(item); added++; space--;
    }
    lesson.words = { at: now, messages: session.messages?.length ?? 0, final: lesson.status === 'done', v: COLLECT_VERSION };
    return added;
  }
  /** The teacher's own item for a word replaces the collected one and keeps any practice already done on it. */
  function absorb(state, items) {
    for (const item of items) {
      if (item.kind !== 'vocab') continue;
      for (const other of Object.values(state.items)) {
        if (other.id === item.id || other.courseId !== item.courseId || other.source !== 'lesson' || other.kind !== 'vocab' || !trainer.sameWord(other, item)) continue;
        if (other.schedule.reps > item.schedule.reps) { item.schedule = other.schedule; item.latestRating = other.latestRating; if (other.modes) item.modes = other.modes; }
        for (const r of state.reviews) if (r.itemId === other.id) r.itemId = item.id;
        delete state.items[other.id];
      }
    }
  }
  /** Collect from every lesson of the scope whose session has moved on since it was last read. */
  function refresh(scope) {
    const s = store.get(), c = domain.course(s, scope.courseId), pending = [];
    for (const { unit } of domain.units(c)) for (const lesson of unit.lessons) {
      if ((scope.lessonId && lesson.id !== scope.lessonId) || (scope.unitId && unit.id !== scope.unitId)) continue;
      const current = lesson.words?.v === COLLECT_VERSION;
      if (!lesson.session?.chatId || (lesson.words?.final && current)) continue;
      const session = record(lesson.session.chatId);
      if (!session || (current && lesson.words.messages === (session.messages?.length ?? 0) && lesson.status !== 'done')) continue;
      pending.push(lesson.id);
    }
    if (pending.length) change(state => { const now = Date.now(); for (const id of pending) collect(state, id, now); });
    void autoTag(scope.courseId);
  }

  function describe(state, item, now) {
    const f = item.fields ?? {}, schedule = item.schedule, strength = scheduler.retrievability(schedule, now);
    return {
      id: item.id, kind: item.kind, sentence: !!item.sentence, lessonId: item.lessonId ?? null, unitId: item.unitId ?? null, source: item.source ?? null, suspended: !!item.suspended,
      term: f.term ?? null, reading: f.reading ?? null, meaning: f.meaning ?? null, language: f.language ?? null,
      form: trainer.formOf(item).form, ambiguous: trainer.ambiguous(state, item),
      example: f.example ?? null, exampleMeaning: f.exampleMeaning ?? null, prompt: item.prompt, answer: item.answer,
      stage: trainer.stageOf(item), strength: strength === null ? null : Math.round(strength * 100),
      due: schedule.state === 0 ? null : schedule.due, isDue: !item.suspended && schedule.state !== 0 && scheduler.isDue(schedule, now, state.settings.dayStart),
      reviews: schedule.reps, lapses: schedule.lapses, latestRating: item.latestRating ?? null,
    };
  }
  function summary(state, scope, now) {
    const items = trainer.scopeItems(state, scope), q = trainer.queue(state, scope, now);
    const stages = Object.fromEntries(trainer.STAGES.map(stage => [stage, 0]));
    for (const item of items) stages[trainer.stageOf(item)]++;
    const { start, end } = scheduler.dayBounds(now, state.settings.dayStart);
    // What comes back on each of the next seven study days; anything overdue counts as today.
    const forecast = Array.from({ length: 7 }, (_, k) => ({ day: start + k * DAY, count: 0 }));
    for (const item of items) {
      if (item.schedule.state === 0) continue;
      const k = Math.max(0, Math.floor((item.schedule.due - start) / DAY));
      if (k < 7) forecast[k].count++;
    }
    const ids = new Set(items.map(i => i.id));
    const today = state.reviews.filter(r => ids.has(r.itemId) && r.at >= start && r.at < end && r.source !== 'taught');
    const next = items.filter(i => i.schedule.state !== 0 && !q.ready.includes(i) && !q.review.includes(i)).map(i => i.schedule.due).sort((a, b) => a - b)[0] ?? null;
    return {
      total: items.length, stages, due: q.ready.length + q.review.length, fresh: q.fresh.length, forecast,
      reviewedToday: today.length, forgottenToday: today.filter(r => r.rating === 1).length, nextDueAt: next,
    };
  }
  const scopeFor = (input) => {
    const s = store.get(), kinds = input.cloze === true ? { kinds: 'vocab', cloze: true } : trainer.KINDS.includes(input.kinds) ? { kinds: input.kinds } : null;
    if (input.chatId) {
      const binding = typeof input.chatId === 'string' && Object.hasOwn(s.bindings, input.chatId) ? s.bindings[input.chatId] : null;
      if (binding?.type !== 'lesson') fail('This session is not a course lesson.');
      const { course: c, lesson } = domain.locateLesson(s, binding.lessonId);
      return { courseId: c.id, lessonId: lesson.id, ...kinds };
    }
    if (input.lessonId) { const { course: c, lesson } = domain.locateLesson(s, input.lessonId); return { courseId: c.id, lessonId: lesson.id, ...kinds }; }
    if (input.unitId) { const { course: c, unit } = domain.locateUnit(s, input.unitId); return { courseId: c.id, unitId: unit.id, ...kinds }; }
    return { courseId: domain.course(s, input.courseId).id, ...kinds };
  };

  // The words of a lesson, a unit or a whole course, with where each one stands.
  register('words', input => {
    const scope = scopeFor(input);
    refresh(scope);
    const s = store.get(), now = Date.now(), c = domain.course(s, scope.courseId);
    const order = new Map(); let n = 0;
    for (const { unit } of domain.units(c)) for (const lesson of unit.lessons) order.set(lesson.id, { index: n++, title: lesson.title, unitId: unit.id, unitTitle: unit.title });
    const items = Object.values(s.items)
      .filter(i => i.courseId === c.id && (!scope.unitId || i.unitId === scope.unitId) && (!scope.lessonId || i.lessonId === scope.lessonId) && trainer.inKinds(i, scope.kinds))
      .sort((a, b) => (order.get(a.lessonId)?.index ?? 1e6) - (order.get(b.lessonId)?.index ?? 1e6) || a.createdAt - b.createdAt);
    const lesson = scope.lessonId ? domain.locateLesson(s, scope.lessonId).lesson : null;
    return {
      scope, courseTitle: c.title, language: c.language || null,
      lesson: lesson ? { id: lesson.id, title: lesson.title, status: lesson.status } : null,
      lessons: Object.fromEntries([...order].map(([id, value]) => [id, value])),
      words: batch(s, () => items.map(item => describe(s, item, now))), summary: summary(s, scope, now),
      // The other half of the review (concepts beside words, or the reverse), so the page can point to it.
      other: scope.kinds ? (() => { const kinds = scope.kinds === 'vocab' ? 'concepts' : 'vocab', q = trainer.queue(s, { ...scope, kinds }, now); return { kinds, total: trainer.scopeItems(s, { ...scope, kinds }).length, waiting: q.ready.length + q.review.length + q.fresh.length }; })() : null,
      forms: { untagged: untagged(s, c.id).length, status: c.tagging?.status ?? null, error: c.tagging?.error ?? null, available: !!ctx.workers?.start && !!resolveModel },
    };
  });

  // ── grammar tags for words that were collected without one ────────────────
  let startTags = null;
  const untagged = (state, courseId) => Object.values(state.items).filter(i => i.courseId === courseId && i.kind === 'vocab' && i.fields?.term && !i.fields.form && !i.formChecked && !i.sentence);
  function settleTags(courseId, requestId, task) {
    try {
      change(state => {
        const c = state.courses.find(x => x.id === courseId); if (!c) return;
        const job = c.tagging; if (!job || job.status !== 'working' || job.requestId !== requestId) return;
        if (task.status !== 'succeeded') { c.tagging = { status: 'failed', error: `Adding grammar tags ${task.status === 'cancelled' ? 'was cancelled' : `failed (${task.error?.message || task.error?.code || task.status})`}.` }; return; }
        for (const entry of task.result?.forms ?? []) {
          const item = state.items[job.ids[entry.n - 1]]; if (!item || item.kind !== 'vocab' || !item.fields) continue;
          const form = String(entry.form ?? '').replace(/^\(|\)$/g, '').trim().slice(0, 80);
          if (form && !item.fields.form) item.fields.form = form;
        }
        // Every word of the batch counts as looked at, tagged or not: a reply that skips words must not be asked again for ever.
        for (const id of job.ids) { const item = state.items[id]; if (item?.kind === 'vocab') item.formChecked = true; }
        delete c.tagging;
      });
      if (task.status === 'succeeded') void autoTag(courseId); // more than one batch of words: carry on
    } catch (error) { console.error('[courses] could not save grammar tags:', error); }
  }
  function watchTags(courseId, requestId, taskId) {
    if (observers.has(taskId)) return;
    observers.set(taskId, () => {});
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (isDisposed()) return;
      settleTags(courseId, requestId, ctx.workers.get(taskId));
      observers.delete(taskId);
    }).catch(error => { if (!isDisposed()) console.error('[courses] worker wait failed:', error); });
  }
  if (ctx.workers?.register && resolveModel) {
    ctx.cleanup?.(ctx.workers.register({ id: 'tag-words-v1', instructions: tagInstructions, resultSchema: tagSchema, validateResult: result => { if (!result || !Array.isArray(result.forms)) fail('Return a form for every word.'); } }));
    const tasks = ctx.workers.list();
    for (const c of store.get().courses) {
      const job = c.tagging; if (job?.status !== 'working') continue;
      const task = tasks.find(t => t.requestId === job.requestId);
      if (!task) change(state => { domain.course(state, c.id).tagging = { status: 'failed', error: 'Adding grammar tags was interrupted before it started.' }; });
      else if (TERMINAL.includes(task.status)) settleTags(c.id, job.requestId, task);
      else watchTags(c.id, job.requestId, task.id);
    }
    startTags = async courseId => {
      const model = await resolveModel(store.get().settings);
      const s = store.get(), c = domain.course(s, courseId);
      if (c.tagging?.status === 'working') return { started: false };
      const batch = untagged(s, courseId).sort((a, b) => a.createdAt - b.createdAt).slice(0, TAG_BATCH);
      if (!batch.length) return { started: false };
      const requestId = randomUUID();
      const prompt = `Language: ${c.language || 'see the words'}\nCourse: ${c.title}\n\n${batch.map((item, index) => { const f = item.fields; return `${index + 1}. ${f.term}${f.reading ? ` (${f.reading})` : ''} = ${f.meaning ?? item.prompt}${f.example ? `\n   in: ${f.example}${f.exampleMeaning ? ` = ${f.exampleMeaning}` : ''}` : ''}`; }).join('\n')}`;
      change(state => { domain.course(state, courseId).tagging = { status: 'working', requestId, ids: batch.map(i => i.id), startedAt: Date.now() }; });
      try {
        const task = ctx.workers.start('tag-words-v1', { requestId, input: { courseId }, prompt, model, purpose: 'background', maxTurns: 4, timeoutMs: 600000, options: { timeoutMs: 300000 } });
        change(state => { domain.course(state, courseId).tagging.taskId = task.id; });
        watchTags(courseId, requestId, task.id);
      } catch (error) {
        change(state => { domain.course(state, courseId).tagging = { status: 'failed', error: `Could not start: ${error.message}` }; });
        throw error;
      }
      return { started: true, count: batch.length };
    };
    register('tag-words', input => startTags(scopeFor(input).courseId));
  }
  /** Tag a course's untagged words without being asked, so a card can say which form it wants. One model call per
   * batch. A failed run is not retried here: the Words page shows the error and a button. */
  async function autoTag(courseId) {
    if (!startTags || isDisposed?.()) return false;
    const ids = courseId ? [courseId] : store.get().courses.filter(c => !c.archived).map(c => c.id);
    for (const id of ids) {
      const s = store.get(), c = s.courses.find(x => x.id === id);
      if (!c || c.tagging || !untagged(s, id).length) continue;
      await startTags(id).catch(() => {}); // no planning model yet, or it could not start: the Words page says why
    }
    return store.get().courses.some(c => ids.includes(c.id) && c.tagging?.status === 'working');
  }
  // Go through a scope's items once, without touching the schedule.
  register('practice-cards', input => {
    const scope = scopeFor(input), s = store.get(), now = Date.now();
    return { cards: batch(s, () => trainer.scopeItems(s, scope).sort((a, b) => a.createdAt - b.createdAt).map(item => trainer.buildCard(s, item, now, undefined, { cloze: !!scope?.cloze }))) };
  });

  return { collect, absorb, autoTag };
}

module.exports = { createWords, wordsInRecord, sentencesInRecord, fenceWords, fenceSentence };
