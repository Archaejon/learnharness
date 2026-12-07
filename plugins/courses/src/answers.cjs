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
module.exports = { normalizeAnswer, typedMatches };
