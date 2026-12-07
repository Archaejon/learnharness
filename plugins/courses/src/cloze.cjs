'use strict';
// Cloze cards: a sentence with one word blanked out, answered by picking from choices or typing.
// A lesson sentence can blank any of its numbered blocks; a single word is blanked in its example sentence.
const { normalizeAnswer } = require('./answers.cjs');

const BLOCK = /\[([^\]]+)\](\d{1,2})/g;
const hasLetter = (value) => /\p{L}/u.test(value);
const strip = (line) => String(line ?? '').replace(BLOCK, '$1');
function parts(line) {
  const out = []; let last = 0, match; BLOCK.lastIndex = 0;
  while ((match = BLOCK.exec(line ?? ''))) {
    if (match.index > last) out.push({ text: line.slice(last, match.index) });
    out.push({ text: match[1], block: Number(match[2]) }); last = BLOCK.lastIndex;
  }
  if (last < String(line ?? '').length) out.push({ text: line.slice(last) });
  return out;
}
const blockText = (line, n) => parts(line).filter(p => p.block === n).map(p => p.text).join(' … ') || null;

/** The words of this item that can be blanked. */
function candidates(item) {
  if (item.kind !== 'vocab') return [];
  const f = item.fields ?? {};
  if (item.sentence?.target) {
    const seen = new Set(), out = [];
    for (const p of parts(item.sentence.target)) {
      if (!p.block || seen.has(p.block) || !hasLetter(p.text)) continue;
      seen.add(p.block);
      out.push({ blank: p.block, term: p.text, reading: blockText(item.sentence.reading, p.block), meaning: blockText(item.sentence.meaning, p.block) });
    }
    return out.length >= 2 ? out : [];
  }
  if (f.term && f.example) {
    const at = String(f.example).toLowerCase().indexOf(String(f.term).toLowerCase());
    // The example has to be more than the word itself.
    if (at >= 0 && hasLetter(f.example.slice(0, at) + f.example.slice(at + f.term.length))) return [{ blank: 0, term: f.example.slice(at, at + f.term.length), reading: f.reading ?? null, meaning: f.meaning ?? null, at }];
  }
  return [];
}
const clozeable = (item) => candidates(item).length > 0;

function pick(list, weight, random) {
  const total = list.reduce((sum, x) => sum + weight(x), 0);
  let target = random() * total;
  for (const x of list) { target -= weight(x); if (target < 0) return x; }
  return list[list.length - 1];
}
/** The gap goes where the learner is weakest: on a word that is new or still being learned, and not where it was last time. */
function chooseBlank(state, item, random) {
  const words = new Map();
  for (const other of Object.values(state.items ?? {})) if (other.courseId === item.courseId && other.kind === 'vocab' && !other.sentence && other.fields?.term) words.set(normalizeAnswer(other.fields.term), other);
  const weight = (c) => {
    const word = words.get(normalizeAnswer(c.term)), s = word?.schedule;
    const need = !s ? 2 : s.state !== 2 ? 4 : s.stability >= 21 ? 1 : 2;
    return need * (item.cloze?.last === c.blank ? 0.2 : 1);
  };
  return pick(candidates(item), weight, random);
}
function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
/** Wrong choices: other words of the same course, nearest in length first so the gap is not given away by shape. */
function distractors(state, item, answer, random, count = 3) {
  const taken = new Set([normalizeAnswer(answer.term)]), pool = [];
  const add = (term, reading) => { const key = normalizeAnswer(term); if (!key || taken.has(key)) return; taken.add(key); pool.push({ term, reading: reading ?? null }); };
  const language = item.fields?.language ?? null;
  for (const other of Object.values(state.items ?? {})) {
    if (other.courseId !== item.courseId || other.kind !== 'vocab' || other.suspended || (other.fields?.language ?? null) !== language) continue;
    if (other.sentence) { if (other.id !== item.id) for (const c of candidates(other)) add(c.term, c.reading); }
    else if (other.fields?.term) add(other.fields.term, other.fields.reading);
  }
  // The sentence's own other words come last: they are plainly wrong, but better than no choices at all.
  const own = candidates(item).filter(c => !taken.has(normalizeAnswer(c.term))).map(c => ({ term: c.term, reading: c.reading }));
  const words = (t) => t.trim().split(/\s+/).length, size = words(answer.term);
  const ranked = shuffle(pool, random).sort((a, b) => Math.abs(words(a.term) - size) - Math.abs(words(b.term) - size));
  return [...ranked.slice(0, Math.max(count, 8)).sort(() => random() - 0.5).slice(0, count), ...own].slice(0, count);
}
/** Everything the card needs to draw the gap, the choices and the check. */
function buildCloze(state, item, random = Math.random) {
  const chosen = chooseBlank(state, item, random), f = item.fields ?? {};
  let before, after, reading = null;
  if (item.sentence) {
    const list = parts(item.sentence.target), index = list.findIndex(p => p.block === chosen.blank);
    before = list.slice(0, index).map(p => p.text).join(''); after = list.slice(index + 1).map(p => p.text).join('');
    if (item.sentence.reading) { let done = false; reading = parts(item.sentence.reading).map(p => (p.block === chosen.blank ? (done ? '' : (done = true, '…')) : p.text)).join('').replace(/\s+/g, ' ').trim(); }
  } else { before = f.example.slice(0, chosen.at); after = f.example.slice(chosen.at + chosen.term.length); }
  const answer = { term: chosen.term, reading: chosen.reading };
  const wrong = distractors(state, item, answer, random);
  return {
    blank: chosen.blank, before, after, reading, language: f.language ?? null,
    meaning: item.sentence ? strip(item.sentence.meaning) : f.exampleMeaning ?? null,
    hint: chosen.meaning, answer,
    options: wrong.length ? shuffle([answer, ...wrong], random) : [],
    full: item.sentence ? f.term : f.example,
  };
}
module.exports = { candidates, clozeable, buildCloze, chooseBlank, distractors, parts };
