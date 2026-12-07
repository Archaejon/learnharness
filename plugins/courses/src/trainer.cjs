'use strict';
// The standalone review trainer: which item comes next, how it is shown, and how
// a self-rating moves its schedule. Pure logic over the plugin state.
const scheduler = require('./scheduler.cjs');
const { normalizeAnswer } = require('./answers.cjs');
const { shared } = require('./batch.cjs');
const cloze = require('./cloze.cjs');

const LEARN_AHEAD = 20 * 60000; // show a pending learning step up to 20 minutes early when nothing else is left
const MODES = ['recall', 'recognition', 'production', 'listening', 'cloze', 'apply'];
const fail = (message) => { throw new Error(message); };
const trainerSettings = (s) => ({ retention: s.retention, learningSteps: s.learningSteps, relearningSteps: s.relearningSteps, dayStart: s.dayStart });

/** Language tags the configured voice set can speak; null means "any". */
function canSpeak(tts, language) {
  if (!tts || tts.provider === 'off') return false;
  if (tts.provider === 'browser' || tts.provider === 'openai' || tts.provider === 'elevenlabs') return true;
  return !!voiceFor(tts, language);
}
const AZURE_DEFAULT_VOICES = {
  'ar-sy': 'ar-SY-AmanyNeural', 'ar-ma': 'ar-MA-MounaNeural', 'ar-eg': 'ar-EG-SalmaNeural', 'ar-lb': 'ar-LB-LaylaNeural', 'ar-jo': 'ar-JO-SanaNeural', 'ar-sa': 'ar-SA-ZariyahNeural', ar: 'ar-SA-ZariyahNeural',
  'fa-ir': 'fa-IR-DilaraNeural', fa: 'fa-IR-DilaraNeural', 'he-il': 'he-IL-HilaNeural', he: 'he-IL-HilaNeural',
  'en-gb': 'en-GB-SoniaNeural', 'en-us': 'en-US-JennyNeural', en: 'en-GB-SoniaNeural',
  'ru-ru': 'ru-RU-SvetlanaNeural', ru: 'ru-RU-SvetlanaNeural', 'az-az': 'az-AZ-BanuNeural', az: 'az-AZ-BanuNeural',
  'fr-fr': 'fr-FR-DeniseNeural', fr: 'fr-FR-DeniseNeural', 'de-de': 'de-DE-KatjaNeural', de: 'de-DE-KatjaNeural', 'es-es': 'es-ES-ElviraNeural', es: 'es-ES-ElviraNeural',
  'tr-tr': 'tr-TR-EmelNeural', tr: 'tr-TR-EmelNeural', 'el-gr': 'el-GR-AthinaNeural', el: 'el-GR-AthinaNeural',
};
/** The learner's own choice for a language wins; then the exact tag; then its base language. */
function voiceFor(tts, language) {
  const tag = String(language || '').trim().toLowerCase();
  if (!tag) return null;
  const overrides = Object.fromEntries(Object.entries(tts?.voices ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const base = tag.split('-')[0];
  return overrides[tag] || overrides[base] || (tts?.provider === 'azure' ? AZURE_DEFAULT_VOICES[tag] || AZURE_DEFAULT_VOICES[base] || null : null);
}

function modesFor(item, tts) {
  const f = item.fields;
  if (item.kind === 'vocab' && f?.term && (f.meaning || item.prompt)) {
    return ['recognition', 'production', ...(canSpeak(tts, f.language) ? ['listening'] : [])];
  }
  return ['recall'];
}
// Like Flashcards' cue choice: weaker and untried routes are favoured, never exclusive.
function chooseMode(item, modes, random = Math.random) {
  const weight = (mode) => ({ 1: 4, 2: 3, 3: 2, 4: 1 }[item.modes?.[mode]] ?? 3);
  const total = modes.reduce((sum, mode) => sum + weight(mode), 0);
  let target = random() * total;
  for (const mode of modes) { target -= weight(mode); if (target < 0) return mode; }
  return modes[modes.length - 1];
}
/** A word's meaning and its grammatical form (who, gender, number): "your (to a man)" → meaning "your", form "to a man".
 * The form is what makes a prompt have one answer when several words share a meaning. */
function formOf(item) {
  const f = item.fields ?? {}, meaning = String(f.meaning ?? item.prompt ?? '');
  if (f.form) return { meaning, form: f.form, own: true };
  const match = /^(.*\S)\s*\(([^()]{1,60})\)$/.exec(meaning.trim());
  return match ? { meaning: match[1], form: match[2], own: false } : { meaning, form: null, own: false };
}
/** Other words of the same course that carry the same meaning: the ones a bare prompt could also be asking for. */
function rivals(state, item) {
  if (item.kind !== 'vocab' || !item.fields?.term) return [];
  const key = normalizeAnswer(formOf(item).meaning);
  if (!key) return [];
  const byMeaning = shared(state, `meanings:${item.courseId}`, () => {
    const index = new Map();
    for (const other of Object.values(state.items ?? {})) {
      if (other.courseId !== item.courseId || other.kind !== 'vocab' || !other.fields?.term) continue;
      const k = normalizeAnswer(formOf(other).meaning); if (!index.has(k)) index.set(k, []); index.get(k).push(other);
    }
    return index;
  });
  return (byMeaning.get(key) ?? []).filter(other => other.id !== item.id && !sameWord(other, item));
}
/** True when nothing on the card tells this word apart from another with the same meaning. */
function ambiguous(state, item) {
  const form = normalizeAnswer(formOf(item).form);
  return rivals(state, item).some(other => normalizeAnswer(formOf(other).form) === form);
}
function vocabBack(item) {
  const f = item.fields ?? {}, lines = [];
  lines.push(`**${f.term ?? item.answer}**${f.reading ? `  ·  *${f.reading}*` : ''}`);
  lines.push(`${f.meaning ?? item.prompt}${f.form ? `  ·  *${f.form}*` : ''}`);
  if (f.literal) lines.push(`Literally: ${f.literal}`);
  if (f.example) lines.push(['> ' + f.example, f.exampleReading ? `> *${f.exampleReading}*` : null, f.exampleMeaning ? `> ${f.exampleMeaning}` : null].filter(Boolean).join('\n'));
  if (f.note) lines.push(f.note);
  return lines.join('\n\n');
}
function intervalText(schedule, now) {
  const ms = schedule.due - now;
  if (ms < 60000) return '<1m';
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  if (ms < 86400000) return `${Math.round(ms / 3600000)}h`;
  const days = Math.round(ms / 86400000);
  return days < 31 ? `${days}d` : days < 365 ? `${(days / 30).toFixed(1).replace(/\.0$/, '')}mo` : `${(days / 365).toFixed(1).replace(/\.0$/, '')}y`;
}
/** The three sittings ask different things of different cards:
 *   words      single words, meaning ↔ word or by ear, rated by the learner;
 *   sentences  a sentence with one word missing, marked by the app, on a schedule of its own;
 *   concepts   a question that applies the idea, marked by the app (a plain card until its questions are written). */
const sentenceCard = (item) => item.kind === 'vocab' && !!item.sentence && cloze.clozeable(item);
/** A word's example sentence is practised on a second schedule, so knowing the word alone does not retire it. */
const inContext = (item, scope) => !!scope?.cloze && !item.sentence;
const scheduleOf = (item, scope) => (inContext(item, scope) ? item.context ?? scheduler.createSchedule(item.createdAt) : item.schedule);
/** One of the item's application questions, not the one asked last time. */
function chooseVariant(item, random = Math.random) {
  const list = Array.isArray(item.variants) ? item.variants : [];
  if (!list.length) return null;
  const others = list.filter(v => v.id !== item.variant?.last);
  const from = others.length ? others : list;
  return from[Math.floor(random() * from.length)] ?? from[0];
}
function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
/** `options.cloze` makes it a sentence card: one word missing. */
function buildCard(state, item, now, random = Math.random, options = {}) {
  const tts = state.settings.tts, f = item.fields ?? {};
  const variant = item.kind !== 'vocab' ? chooseVariant(item, random) : null;
  const mode = options.cloze && cloze.clozeable(item) ? 'cloze' : variant ? 'apply' : chooseMode(item, modesFor(item, tts), random);
  const audio = f.term && canSpeak(tts, f.language) ? { text: f.term, language: f.language } : null;
  const exampleAudio = f.example && canSpeak(tts, f.language) ? { text: f.example, language: f.language } : null;
  const preview = scheduler.preview(scheduleOf(item, mode === 'cloze' ? { cloze: true } : null), now, trainerSettings(state.settings));
  const card = {
    itemId: item.id, courseId: item.courseId, kind: item.kind, mode, isNew: scheduleOf(item, mode === 'cloze' ? { cloze: true } : null).state === 0,
    intervals: Object.fromEntries(Object.entries(preview).map(([rating, next]) => [rating, intervalText(next, now)])),
  };
  if (mode === 'apply') {
    const choice = variant.type === 'choice';
    const options = choice ? shuffled(variant.options.map((text, index) => ({ text, right: index === variant.answer })), random) : [];
    return {
      ...card, front: { instruction: choice ? 'Choose the answer.' : 'Type the answer.' },
      apply: { id: variant.id, type: variant.type, question: variant.question, options, accept: choice ? [] : variant.accept, why: variant.why ?? null },
      back: { text: `${item.prompt}\n\n${item.answer}`, audio: null },
    };
  }
  if (mode === 'recall') return { ...card, front: { text: item.prompt }, back: { text: item.answer, audio } };
  // A whole sentence is drawn as its coloured blocks instead of plain text.
  const drawn = item.sentence ? { meta: f.language ? `lang=${f.language}` : '', source: ['target', 'reading', 'meaning', 'literal', 'forms', 'tags'].filter(key => item.sentence[key]).map(key => `${key}: ${item.sentence[key]}`).join('\n') } : null;
  if (drawn) card.sentence = drawn;
  const back = { text: vocabBack(item), audio, exampleAudio };
  if (mode === 'cloze') {
    const gap = cloze.buildCloze(state, item, random);
    return { ...card, cloze: { ...gap, audio: canSpeak(tts, f.language) ? { text: gap.full, language: f.language } : null }, front: { instruction: 'Which word is missing?' }, back: { ...back, audio: canSpeak(tts, f.language) ? { text: gap.full, language: f.language } : null }, typed: { accept: [gap.answer.term, gap.answer.reading].filter(Boolean), language: f.language } };
  }
  if (mode === 'recognition') return { ...card, front: { text: f.term, large: true, language: f.language, instruction: drawn ? 'What does this sentence mean?' : 'What does this mean?' }, back };
  if (mode === 'listening') return { ...card, front: { audio, instruction: 'Listen. What does it mean?' }, back };
  // Producing the word needs a prompt with one answer: its form is shown with the meaning, and
  // words that would otherwise fit as well are named so the learner knows which one is not meant.
  const shape = formOf(item), others = rivals(state, item), same = normalizeAnswer(shape.form);
  const alike = others.filter(other => normalizeAnswer(formOf(other).form) === same).slice(0, 4);
  return {
    ...card,
    front: { text: shape.own ? shape.meaning : f.meaning ?? item.prompt, instruction: drawn ? 'Say the whole sentence, or type it.' : 'Say or type it.', ...(shape.own ? { form: shape.form } : {}), ...(alike.length ? { not: alike.map(other => ({ term: other.fields.term, reading: other.fields.reading ?? null })) } : {}) },
    back, typed: { accept: [f.term, f.reading].filter(Boolean), language: f.language, rivals: others.slice(0, 12).map(other => ({ accept: [other.fields.term, other.fields.reading].filter(Boolean), term: other.fields.term, form: formOf(other).form })) },
  };
}

/** Review is split in two: vocabulary (words and whole sentences) and concepts (patterns, concepts, facts, skills). */
const KINDS = ['vocab', 'concepts'];
const inKinds = (item, kinds) => (kinds === 'vocab' ? item.kind === 'vocab' : kinds === 'concepts' ? item.kind !== 'vocab' : true);
/** Sentences belong to the sentence sitting and leave the word sitting; everything else is unchanged. */
const inSitting = (item, scope) => (scope?.cloze ? cloze.clozeable(item) : scope?.kinds === 'vocab' ? !sentenceCard(item) : true);
function scopeItems(state, scope) {
  const archived = new Set(state.courses.filter(c => c.archived).map(c => c.id));
  const known = new Set(state.courses.map(c => c.id));
  return Object.values(state.items).filter(i => !i.suspended && known.has(i.courseId) && !archived.has(i.courseId) && (!scope?.courseId || i.courseId === scope.courseId) && (!scope?.unitId || i.unitId === scope.unitId) && (!scope?.lessonId || i.lessonId === scope.lessonId) && inKinds(i, scope?.kinds) && inSitting(i, scope));
}
const fromLesson = (item) => item.source === 'lesson';
/** Where an item stands, in the learner's terms. */
const STAGES = ['new', 'learning', 'familiar', 'known'];
const KNOWN_AFTER_DAYS = 21;
function stageOf(item, scope) {
  const s = scheduleOf(item, scope);
  if (s.state === 0) return 'new';
  if (s.state === 1 || s.state === 3) return 'learning';
  return s.stability >= KNOWN_AFTER_DAYS ? 'known' : 'familiar';
}
function newToday(state, now) {
  const { start, end } = scheduler.dayBounds(now, state.settings.dayStart);
  return state.reviews.filter(r => r.introduced && !r.taught && r.at >= start && r.at < end).length;
}
/** Buckets in presentation order: learning steps that are ready, due reviews, new items, then learning steps coming up. */
function queue(state, scope, now) {
  // An example sentence waits until its word has been met: the sentence sitting never introduces a word.
  const items = scopeItems(state, scope).filter(i => !inContext(i, scope) || i.schedule.state !== 0), of = (i) => scheduleOf(i, scope);
  const learning = items.filter(i => of(i).state === 1 || of(i).state === 3).sort((a, b) => of(a).due - of(b).due);
  const ready = learning.filter(i => of(i).due <= now);
  const ahead = learning.filter(i => of(i).due > now && of(i).due <= now + LEARN_AHEAD);
  const review = items.filter(i => of(i).state === 2 && scheduler.isDue(of(i), now, state.settings.dayStart)).sort((a, b) => of(a).due - of(b).due || a.createdAt - b.createdAt);
  const allowance = Math.max(0, state.settings.newPerDay - newToday(state, now));
  // Words met in a lesson have already been taught, so the daily limit on new items does not hold them back.
  // The same goes for the example sentence of a word that is already under way.
  const unseen = items.filter(i => of(i).state === 0).sort((a, b) => a.createdAt - b.createdAt), taught = (i) => fromLesson(i) || inContext(i, scope);
  const fresh = [...unseen.filter(taught), ...unseen.filter(i => !taught(i)).slice(0, allowance)];
  return { ready, review, fresh, ahead, later: learning.filter(i => of(i).due > now + LEARN_AHEAD) };
}
function nextCard(state, scope, now, random = Math.random) {
  const q = queue(state, scope, now);
  const item = q.ready[0] ?? q.review[0] ?? q.fresh[0] ?? q.ahead[0] ?? null;
  const counts = { learning: q.ready.length + q.ahead.length, review: q.review.length, new: q.fresh.length };
  const upcoming = [...q.ahead, ...q.later].map(i => scheduleOf(i, scope).due).sort((a, b) => a - b)[0] ?? null;
  return { card: item ? buildCard(state, item, now, random, { cloze: !!scope?.cloze }) : null, counts, total: counts.learning + counts.review + counts.new, nextDueAt: item ? null : upcoming };
}
function rateCard(state, input, now) {
  const item = Object.hasOwn(state.items, input.itemId) ? state.items[input.itemId] : fail('That review item no longer exists.');
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 4) fail('Rate the card Again, Hard, Good or Easy.');
  if (!MODES.includes(input.mode)) fail('Unknown card type.');
  if (item.suspended) fail('That review item is suspended.');
  // A word's example sentence moves its own schedule and leaves the word's alone.
  const scope = input.mode === 'cloze' ? { cloze: true } : null, context = inContext(item, scope);
  const introduced = !context && item.schedule.state === 0, before = stageOf(item, scope);
  const next = scheduler.rate(scheduleOf(item, scope), input.rating, now, trainerSettings(state.settings));
  if (context) item.context = next; else { item.schedule = next; item.latestRating = input.rating; }
  item.modes = { ...(item.modes ?? {}), [input.mode]: input.rating };
  if (input.mode === 'cloze' && Number.isInteger(input.blank)) item.cloze = { last: input.blank };
  if (input.mode === 'apply' && typeof input.variant === 'string') item.variant = { last: input.variant.slice(0, 40) };
  state.reviews.push({ at: now, itemId: item.id, rating: input.rating, source: 'trainer', mode: input.mode, ...(introduced ? { introduced: true, ...(fromLesson(item) ? { taught: true } : {}) } : {}) });
  return { item, before, after: stageOf(item, scope), due: next.due };
}

function statistics(state, scope, now) {
  const items = scopeItems(state, scope), ids = new Set(items.map(i => i.id));
  const states = { new: 0, learning: 0, review: 0, relearning: 0 };
  for (const i of items) states[['new', 'learning', 'review', 'relearning'][scheduleOf(i, scope).state]]++;
  const { start } = scheduler.dayBounds(now, state.settings.dayStart);
  const activity = Array.from({ length: 14 }, (_, k) => ({ day: scheduler.studyDay(start - (13 - k) * 86400000 + 3600000, state.settings.dayStart), count: 0 }));
  const byDay = new Map(activity.map(a => [a.day, a]));
  for (const r of state.reviews) { if (!ids.has(r.itemId) || r.source === 'taught') continue; const slot = byDay.get(scheduler.studyDay(r.at, state.settings.dayStart)); if (slot) slot.count++; }
  const q = queue(state, scope, now);
  return { total: items.length, states, dueNow: q.ready.length + q.review.length, newAvailable: q.fresh.length, activity };
}

// ── importing vocabulary ──────────────────────────────────────────────────
/** One entry per line: term, meaning, then optionally reading, example, example meaning.
 * Columns are separated by a tab, or by " | " / ";" when the line has no tab. */
function parseImport(text, language) {
  if (typeof text !== 'string' || !text.trim()) fail('Paste at least one line.');
  const rows = [], problems = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const cells = (line.includes('\t') ? line.split('\t') : line.includes(' | ') ? line.split(' | ') : line.split(';')).map(c => c.trim());
    const [term, meaning, reading, example, exampleMeaning] = cells;
    if (!term || !meaning) { problems.push(`Line ${index + 1}: needs a term and a meaning.`); continue; }
    rows.push({ kind: 'vocab', prompt: meaning, answer: term, fields: { term, meaning, ...(reading ? { reading } : {}), ...(example ? { example } : {}), ...(exampleMeaning ? { exampleMeaning } : {}), ...(language ? { language } : {}) } });
  }
  if (!rows.length) fail(problems[0] ?? 'No entries found.');
  if (rows.length > 2000) fail('Import at most 2,000 entries at a time.');
  return { rows, problems };
}
/** Two entries are the same word when they are written alike and nothing else sets them apart:
 * unpointed Arabic or Hebrew writes several forms the same way (inta / inti), and those are different words to learn. */
function sameWord(a, b) {
  if (duplicateKey(a) !== duplicateKey(b)) return false;
  const ra = normalizeAnswer(a.fields?.reading), rb = normalizeAnswer(b.fields?.reading);
  if (!ra || !rb || ra === rb) return true;
  // Transliterations vary (keef / kīf), so a different reading alone is not a different word:
  // the pointing, the meaning or the form has to differ as well.
  const raw = (item) => String(item.fields?.term ?? item.answer ?? '').normalize('NFC').trim();
  const fa = formOf(a), fb = formOf(b);
  return raw(a) === raw(b) && normalizeAnswer(fa.meaning) === normalizeAnswer(fb.meaning) && normalizeAnswer(fa.form) === normalizeAnswer(fb.form);
}
function duplicateKey(item) { return normalizeAnswer(item.fields?.term ?? item.answer); }

module.exports = { KINDS, inKinds, inSitting, sentenceCard, scheduleOf, chooseVariant, sameWord, formOf, rivals, ambiguous, STAGES, KNOWN_AFTER_DAYS, stageOf, fromLesson, scopeItems, MODES, LEARN_AHEAD, AZURE_DEFAULT_VOICES, trainerSettings, canSpeak, voiceFor, modesFor, chooseMode, buildCard, queue, nextCard, rateCard, statistics, parseImport, duplicateKey, vocabBack, intervalText };
