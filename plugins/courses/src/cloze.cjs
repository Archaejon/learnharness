'use strict';
// Cloze cards: a sentence with one word blanked out, answered by picking from choices or typing.
// A lesson sentence can blank any of its numbered blocks; a single word is blanked in its example sentence.
const { normalizeAnswer } = require('./answers.cjs');
const { shared } = require('./batch.cjs');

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
    const seen = new Set(), out = [], list = parts(item.sentence.target), split = new Set();
    for (const p of list) { if (!p.block) continue; if (seen.has(p.block)) split.add(p.block); seen.add(p.block); }
    seen.clear();
    for (const p of list) {
      if (!p.block || seen.has(p.block) || !hasLetter(p.text)) continue;
      seen.add(p.block);
      if (split.has(p.block)) continue; // a block in two places (ma … sh) cannot be one gap
      out.push({ blank: p.block, term: p.text, reading: blockText(item.sentence.reading, p.block), meaning: blockText(item.sentence.meaning, p.block) });
    }
    return out.length >= 2 ? out : [];
  }
  if (f.term && f.example) {
    const at = whole(String(f.example), String(f.term));
    // The example has to be more than the word itself.
    if (at >= 0 && hasLetter(f.example.slice(0, at) + f.example.slice(at + f.term.length))) return [{ blank: 0, term: f.example.slice(at, at + f.term.length), reading: f.reading ?? null, meaning: f.meaning ?? null, at }];
  }
  return [];
}
/** Where the term stands in the example as a word of its own (not inside a longer word), or -1.
 * A free-standing occurrence is preferred. Failing that, a word of three letters or more may carry an ending of up to
 * three letters (cats, bēt-ī), and in Hebrew and Arabic also particles written onto its front (ha-bayit). */
function whole(example, term) {
  const want = term.toLowerCase(), size = term.length, inside = /[\p{L}\p{M}\p{N}]/u;
  if (!size) return -1;
  const joined = /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(term), long = [...term.replace(/\p{M}/gu, '')].length >= 3;
  let prefixed = -1;
  for (let i = 0; i + size <= example.length; i++) {
    if (example.slice(i, i + size).toLowerCase() !== want) continue;
    const letters = (text) => [...text.replace(/\p{M}/gu, '')].length;
    const lead = /[\p{L}\p{M}\p{N}]*$/u.exec(example.slice(0, i))[0], tail = /^[\p{L}\p{M}\p{N}]*/u.exec(example.slice(i + size))[0];
    if (!lead && !tail) return i;
    if (long && prefixed < 0 && letters(tail) <= 3 && (joined ? letters(lead) <= 3 : !lead)) prefixed = i;
  }
  return prefixed;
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
  const words = shared(state, `words:${item.courseId}`, () => {
    const index = new Map();
    for (const other of Object.values(state.items ?? {})) if (other.courseId === item.courseId && other.kind === 'vocab' && !other.sentence && other.fields?.term) index.set(normalizeAnswer(other.fields.term), other);
    return index;
  });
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
  const language = item.fields?.language ?? null;
  // Every word the course could offer as a wrong choice, with the item it came from.
  const all = shared(state, `choices:${item.courseId}:${language}`, () => {
    const list = [];
    for (const other of Object.values(state.items ?? {})) {
      if (other.courseId !== item.courseId || other.kind !== 'vocab' || other.suspended || (other.fields?.language ?? null) !== language) continue;
      if (other.sentence) for (const c of candidates(other)) list.push({ from: other.id, sentence: true, term: c.term, reading: c.reading ?? null, key: normalizeAnswer(c.term) });
      else if (other.fields?.term) list.push({ from: other.id, term: other.fields.term, reading: other.fields.reading ?? null, key: normalizeAnswer(other.fields.term) });
    }
    return list;
  });
  for (const entry of all) {
    if ((entry.sentence && entry.from === item.id) || !entry.key || taken.has(entry.key)) continue;
    taken.add(entry.key); pool.push({ term: entry.term, reading: entry.reading });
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
