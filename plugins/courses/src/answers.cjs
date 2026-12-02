'use strict';
// Shared by the backend grader and the quiz screen. No Node or browser APIs.

/** Typed answers compare without case, punctuation, Latin diacritics or
 * Arabic/Hebrew pointing, so "kətab", "Ketab." and "كَتَبَ"/"كتب" each match
 * their own unpointed form. Transliteration marks (ā, ž, ḥ) are ignored too,
 * which is deliberately lenient. */
function normalizeAnswer(value) {
  return String(value ?? '').normalize('NFKD')
    .replace(/[̀-֑ͯ-ׇؐ-ًؚ-ٰٟۖ-ۭـ]/g, '')
    .replace(/[‘’ʼʻʿʾ`´]/g, "'")
    .toLowerCase().replace(/[.,;:!?؟،«»"“”()[\]{}…\-–—_/\\]/g, ' ').replace(/\s+/g, ' ').trim();
}
function typedMatches(accept, given) {
  const normalized = normalizeAnswer(given);
  return !!normalized && accept.some(a => normalizeAnswer(a) === normalized);
}
module.exports = { normalizeAnswer, typedMatches };
