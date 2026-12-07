'use strict';
// Shared by the backend grader and the quiz screen. No Node or browser APIs.

/** Typed answers compare without case, punctuation, Latin diacritics or
 * Arabic/Hebrew pointing, so "kətab", "Ketab." and "كَتَبَ"/"كتب" each match
 * their own unpointed form. Transliteration marks (ā, ž, ḥ) are ignored too,
 * which is deliberately lenient. */
function normalise(text) {
  return text.normalize('NFKD')
    .replace(/[̀-֑ͯ-ׇؐ-ًؚ-ٰٟۖ-ۭـ]/g, '')
    .replace(/[‘’ʼʻʿʾ`´]/g, "'")
    .toLowerCase().replace(/[.,;:!?؟،«»"“”()[\]{}…\-–—_/\\]/g, ' ').replace(/\s+/g, ' ').trim();
}
// The word lists compare every word with every other, so the same few thousand strings are normalised over and over.
const seen = new Map();
function normalizeAnswer(value) {
  const text = String(value ?? '');
  let out = seen.get(text);
  if (out === undefined) { out = normalise(text); if (seen.size >= 20000) seen.clear(); seen.set(text, out); }
  return out;
}
function typedMatches(accept, given) {
  const normalized = normalizeAnswer(given);
  return !!normalized && accept.some(a => normalizeAnswer(a) === normalized);
}
/** A plain number, however it is written: "0.25", "0,25", ".25", "1/4", "25%", "2.5e-1", "−3". Anything else is null. */
function numberOf(value) {
  let t = String(value ?? '').trim().replace(/[−–]/g, '-').replace(/\s+/g, '');
  // 1,000 and 12,500.5 group thousands; any other comma between digits is a decimal comma.
  t = /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?%?$/.test(t) ? t.replace(/,/g, '') : t.replace(/(\d),(\d)/g, '$1.$2');
  const one = (x) => (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(x) ? Number(x) : NaN);
  const percent = t.endsWith('%'), body = percent ? t.slice(0, -1) : t, parts = body.split('/');
  const n = parts.length === 2 ? one(parts[0]) / one(parts[1]) : parts.length === 1 ? one(body) : NaN;
  return Number.isFinite(n) ? (percent ? n / 100 : n) : null;
}
/** Like typedMatches, and a number also matches a key that is the same number written another way (to 0.5%). */
function answerMatches(accept, given) {
  if (typedMatches(accept, given)) return true;
  const n = numberOf(given);
  return n !== null && accept.some(a => { const k = numberOf(a); return k !== null && Math.abs(n - k) <= Math.max(Math.abs(k) * 0.005, 1e-12); });
}
module.exports = { normalizeAnswer, typedMatches, numberOf, answerMatches };
