'use strict';
// Vocabulary that lessons build up by themselves. Every bracketed block of a
// `sentence` fence the teacher wrote is a word the learner has just met with
// its meaning, so it is collected into the lesson's review items without the
// teacher having to list it. This file also answers "how well do I know these
// words": a stage and a memory strength per item, and what comes back when.
const scheduler = require('./scheduler.cjs');
const trainer = require('./trainer.cjs');

const DAY = 86400000;
const MAX_PER_LESSON = 60;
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
  const data = {};
  for (const raw of String(source).split(/\r?\n/)) {
    const match = /^\s*(target|reading|meaning)\s*:\s*(.*\S)\s*$/i.exec(raw);
    if (match) data[match[1].toLowerCase()] = match[2];
  }
  if (!data.target || !data.meaning) return [];
  const language = /(?:^|\s)lang(?:uage)?=["']?([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/.exec(meta ?? '')?.[1];
  const target = blocks(data.target), meaning = blocks(data.meaning), reading = blocks(data.reading);
  const words = [];
  for (const [n, parts] of target) {
    const term = tidy(parts.join(' … ')), gloss = tidy((meaning.get(n) ?? []).join(' … '));
    if (!term || !gloss || !hasLetter(term) || !hasLetter(gloss) || term.length > 80 || gloss.length > 160) continue;
    const spoken = tidy((reading.get(n) ?? []).join(' … '));
    const whole = target.size > 1;
    words.push({
      term, meaning: gloss, ...(spoken ? { reading: spoken } : {}), ...(language ? { language } : {}),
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
/** Words taught in a session, in the order they first appeared. */
function wordsInRecord(record) {
  const seen = new Set(), words = [];
  for (const text of assistantStrings(record)) {
    const fence = /```sentence([^\n]*)\n([\s\S]*?)```/g;
    let match;
    while ((match = fence.exec(text))) for (const word of fenceWords(match[1], match[2])) {
      const key = trainer.duplicateKey({ fields: word });
      if (!key || seen.has(key)) continue;
      seen.add(key); words.push(word);
    }
  }
  return words;
}

function createWords({ ctx, store, change, register, domain }) {
  const fail = (message) => { throw new Error(message); };
  const record = (chatId) => { try { return chatId ? ctx.learning.getSession(chatId) : null; } catch { return null; } };

  /** Add the words a lesson's session has taught so far. Returns how many were new. */
  function collect(state, lessonId, now) {
    const { course: c, unit, lesson } = domain.locateLesson(state, lessonId);
    if (c.subject !== 'language' && c.subject !== 'text-study') return 0;
    const session = record(lesson.session?.chatId);
    if (!session) return 0;
    const own = Object.values(state.items).filter(i => i.courseId === c.id);
    const known = new Set(own.filter(i => i.kind === 'vocab').map(trainer.duplicateKey));
    let room = MAX_PER_LESSON - own.filter(i => i.lessonId === lesson.id && i.source === 'lesson').length, added = 0;
    for (const word of wordsInRecord(session)) {
      if (room <= 0) break;
      const key = trainer.duplicateKey({ fields: word });
      if (known.has(key)) continue;
      let item;
      try { item = domain.newItem({ courseId: c.id, unitId: unit.id, lessonId: lesson.id, language: c.language }, { kind: 'vocab', prompt: word.meaning, answer: word.term, fields: word }, 'Word', now + added); }
      catch { continue; } // an odd block is not worth failing the lesson for
      item.source = 'lesson';
      state.items[item.id] = item; known.add(key); added++; room--;
    }
    lesson.words = { at: now, messages: session.messages?.length ?? 0, final: lesson.status === 'done' };
    return added;
  }
  /** The teacher's own item for a word replaces the collected one and keeps any practice already done on it. */
  function absorb(state, items) {
    for (const item of items) {
      if (item.kind !== 'vocab') continue;
      const key = trainer.duplicateKey(item);
      for (const other of Object.values(state.items)) {
        if (other.id === item.id || other.courseId !== item.courseId || other.source !== 'lesson' || other.kind !== 'vocab' || trainer.duplicateKey(other) !== key) continue;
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
      if (!lesson.session?.chatId || lesson.words?.final) continue;
      const session = record(lesson.session.chatId);
      if (!session || (lesson.words && lesson.words.messages === (session.messages?.length ?? 0) && lesson.status !== 'done')) continue;
      pending.push(lesson.id);
    }
    if (pending.length) change(state => { const now = Date.now(); for (const id of pending) collect(state, id, now); });
  }

  function describe(state, item, now) {
    const f = item.fields ?? {}, schedule = item.schedule, strength = scheduler.retrievability(schedule, now);
    return {
      id: item.id, kind: item.kind, lessonId: item.lessonId ?? null, unitId: item.unitId ?? null, source: item.source ?? null, suspended: !!item.suspended,
      term: f.term ?? null, reading: f.reading ?? null, meaning: f.meaning ?? null, language: f.language ?? null,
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
    const s = store.get();
    if (input.chatId) {
      const binding = typeof input.chatId === 'string' && Object.hasOwn(s.bindings, input.chatId) ? s.bindings[input.chatId] : null;
      if (binding?.type !== 'lesson') fail('This session is not a course lesson.');
      const { course: c, lesson } = domain.locateLesson(s, binding.lessonId);
      return { courseId: c.id, lessonId: lesson.id };
    }
    if (input.lessonId) { const { course: c, lesson } = domain.locateLesson(s, input.lessonId); return { courseId: c.id, lessonId: lesson.id }; }
    if (input.unitId) { const { course: c, unit } = domain.locateUnit(s, input.unitId); return { courseId: c.id, unitId: unit.id }; }
    return { courseId: domain.course(s, input.courseId).id };
  };

  // The words of a lesson, a unit or a whole course, with where each one stands.
  register('words', input => {
    const scope = scopeFor(input);
    refresh(scope);
    const s = store.get(), now = Date.now(), c = domain.course(s, scope.courseId);
    const order = new Map(); let n = 0;
    for (const { unit } of domain.units(c)) for (const lesson of unit.lessons) order.set(lesson.id, { index: n++, title: lesson.title, unitId: unit.id, unitTitle: unit.title });
    const items = Object.values(s.items)
      .filter(i => i.courseId === c.id && (!scope.unitId || i.unitId === scope.unitId) && (!scope.lessonId || i.lessonId === scope.lessonId))
      .sort((a, b) => (order.get(a.lessonId)?.index ?? 1e6) - (order.get(b.lessonId)?.index ?? 1e6) || a.createdAt - b.createdAt);
    const lesson = scope.lessonId ? domain.locateLesson(s, scope.lessonId).lesson : null;
    return {
      scope, courseTitle: c.title, language: c.language || null,
      lesson: lesson ? { id: lesson.id, title: lesson.title, status: lesson.status } : null,
      lessons: Object.fromEntries([...order].map(([id, value]) => [id, value])),
      words: items.map(item => describe(s, item, now)), summary: summary(s, scope, now),
    };
  });
  // Go through a scope's items once, without touching the schedule.
  register('practice-cards', input => {
    const scope = scopeFor(input), s = store.get(), now = Date.now();
    return { cards: trainer.scopeItems(s, scope).sort((a, b) => a.createdAt - b.createdAt).map(item => trainer.buildCard(s, item, now)) };
  });

  return { collect, absorb, refresh, describe, summary, scopeFor };
}

module.exports = { createWords, wordsInRecord, fenceWords };
