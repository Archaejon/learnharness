'use strict';
// A read-only pass over many items (the word list, a practice sitting) asks the same questions of the whole
// item list for every item. Inside batch(), those answers are worked out once and shared.
// Never wrap code that changes the state: the shared answers would go stale.
let current = null;
function batch(state, run) {
  const outer = current; current = { items: state.items, memo: new Map() };
  try { return run(); } finally { current = outer; }
}
function shared(state, key, make) {
  if (!current || current.items !== state.items) return make();
  if (!current.memo.has(key)) current.memo.set(key, make());
  return current.memo.get(key);
}
module.exports = { batch, shared };
