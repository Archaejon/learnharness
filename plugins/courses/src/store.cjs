'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./atomic.cjs');
const speech = require('./tts.cjs');

const defaults = () => ({
  // Spaced review (FSRS-6, shared with the scheduler module).
  retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], dayStart: 4,
  // Lessons.
  warmupItems: 5, autoPlan: true, plannerSlot: 'strong',
  // Unit quizzes.
  quizLength: 10, passMark: 0.8,
  // Review trainer: manually added or imported items introduced per day.
  newPerDay: 20,
  // Text-to-speech (keys are kept in a separate file, never in this snapshot).
  tts: speech.defaults(),
});

const empty = () => ({ version: 1, revision: 0, settings: defaults(), courses: [], items: {}, bindings: {}, reviews: [] });

function valid(state) {
  return state && state.version === 1 && Number.isSafeInteger(state.revision) && Array.isArray(state.courses) &&
    state.items && typeof state.items === 'object' && !Array.isArray(state.items) &&
    state.bindings && typeof state.bindings === 'object' && !Array.isArray(state.bindings) &&
    Array.isArray(state.reviews) && state.settings && typeof state.settings === 'object';
}

/** One versioned JSON snapshot, replaced atomically. One backend process owns writes. */
function openStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'courses.json');
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read Courses data: ${error.message}`);
    state = empty();
  }
  if (!valid(state)) throw new Error('Unsupported or invalid Courses data. No data was changed.');
  // Settings added by later versions resolve through defaults without a rewrite.
  state.settings = { ...defaults(), ...state.settings, tts: { ...speech.defaults(), ...(state.settings.tts ?? {}) } };
  return {
    file,
    get: () => state,
    change(update) {
      const next = structuredClone(state);
      const result = update(next);
      next.revision++;
      atomicWrite(file, JSON.stringify(next));
      state = next;
      return result;
    },
  };
}
module.exports = { openStore, defaults, empty, atomicWrite };
