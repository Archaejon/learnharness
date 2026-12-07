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

const VERSION = 2;
const empty = () => ({ version: VERSION, revision: 0, settings: defaults(), courses: [], items: {}, bindings: {}, reviews: [] });

function valid(state) {
  return state && Number.isSafeInteger(state.revision) && Array.isArray(state.courses) &&
    state.items && typeof state.items === 'object' && !Array.isArray(state.items) &&
    state.bindings && typeof state.bindings === 'object' && !Array.isArray(state.bindings) &&
    Array.isArray(state.reviews) && state.settings && typeof state.settings === 'object';
}

// On disk (format 2):
//   courses.json                    settings, bindings, the order of the courses, and everything that is not one course's own
//   course-data/<id>.json           one course: its outline, its review items and its recent review log
//   course-data/<id>.history.jsonl  that course's review log older than KEEP_DAYS, one entry per line, never read back
// In memory the callers still see one state object: { courses, items, reviews, … }.
const KEEP_DAYS = 90, DAY = 86400000;
const FOLDER = 'course-data', LOOSE = '_other';
const OWN = new Set(['version', 'revision', 'courses', 'items', 'reviews']);
// Test runs check that a change which names one course really touched no other.
const CHECK = !!process.env.NODE_TEST_CONTEXT || process.env.COURSES_STORE_CHECK === '1';

const safeName = id => (/^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : encodeURIComponent(id).replace(/[.*]/g, '_'));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The state cut into what each file holds: one body per course, and the rest. */
function parts(state, only) {
  const owner = new Map(), bodies = new Map();
  for (const c of state.courses) if (!only || c.id === only) bodies.set(c.id, { course: c, items: {}, reviews: [] });
  const known = new Set(state.courses.map(c => c.id));
  const loose = { items: {}, reviews: [] };
  for (const [id, item] of Object.entries(state.items)) {
    const home = known.has(item.courseId) ? item.courseId : null;
    owner.set(id, home);
    const body = home ? bodies.get(home) : loose;
    if (body) body.items[id] = item;
  }
  for (const r of state.reviews) {
    const home = owner.get(r.itemId) ?? null, body = home ? bodies.get(home) : loose;
    if (body) body.reviews.push(r);
  }
  const rest = {};
  for (const [key, value] of Object.entries(state)) if (!OWN.has(key)) rest[key] = value;
  return { bodies, index: { order: state.courses.map(c => c.id), ...rest, items: loose.items, reviews: loose.reviews } };
}

function openStore(directory, { now = Date.now() } = {}) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'courses.json'), folder = path.join(directory, FOLDER);
  const courseFile = id => path.join(folder, `${safeName(id)}.json`);
  const historyFile = id => path.join(folder, `${safeName(id)}.history.jsonl`);
  const saved = new Map(); // course id → the body last written, as text
  let state, stale = false;

  const writeCourse = (id, text, revision) => { atomicWrite(courseFile(id), `{"version":${VERSION},"revision":${revision},"body":${text}}`); saved.set(id, text); };
  const writeIndex = (index, revision) => atomicWrite(file, JSON.stringify({ version: VERSION, revision, ...index }));
  /** Courses first, the index last: the index is what makes a new course exist and a deleted one gone. */
  function save(next, only) {
    const { bodies, index } = parts(next, only);
    for (const [id, body] of bodies) { const text = JSON.stringify(body); if (saved.get(id) !== text) writeCourse(id, text, next.revision); }
    writeIndex(index, next.revision);
    if (only) return;
    for (const id of [...saved.keys()]) if (!bodies.has(id)) { saved.delete(id); for (const f of [courseFile(id), historyFile(id)]) fs.rmSync(f, { force: true }); }
  }

  let raw;
  try { raw = readJson(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read Courses data: ${error.message}`);
    raw = null;
  }
  if (raw === null) state = empty();
  else if (raw.version === 1) {
    // The single-file format. Keep the file as it was, then split it.
    if (!valid(raw)) throw new Error('Unsupported or invalid Courses data. No data was changed.');
    const backup = path.join(directory, 'courses.v1.backup.json');
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
    state = { ...raw, version: VERSION }; stale = true;
  } else if (raw.version === VERSION && Array.isArray(raw.order)) {
    const { order, items, reviews, version: _v, ...rest } = raw;
    state = { ...rest, version: VERSION, courses: [], items: {}, reviews: [...(Array.isArray(reviews) ? reviews : [])] };
    const from = new Map(); // item id → revision of the file it was read from
    for (const id of order) {
      let chunk;
      try { chunk = readJson(courseFile(id)); }
      catch (error) { throw new Error(`Courses data is incomplete (${path.basename(courseFile(id))}: ${error.code === 'ENOENT' ? 'missing' : error.message}). No data was changed.`); }
      const body = chunk?.body;
      if (chunk?.version !== VERSION || !body?.course || body.course.id !== id || !body.items || !Array.isArray(body.reviews)) throw new Error('Unsupported or invalid Courses data. No data was changed.');
      state.courses.push(body.course);
      for (const [itemId, item] of Object.entries(body.items)) {
        // A stop between two file writes can leave a moved item in both courses; the later write holds the truth.
        if (from.has(itemId)) { stale = true; if (from.get(itemId) >= chunk.revision) continue; }
        state.items[itemId] = item; from.set(itemId, chunk.revision);
      }
      state.reviews.push(...body.reviews);
      saved.set(id, JSON.stringify(body));
    }
    Object.assign(state.items, items && typeof items === 'object' ? { ...items, ...state.items } : {});
    state.reviews.sort((a, b) => a.at - b.at);
  } else throw new Error('Unsupported or invalid Courses data. No data was changed.');
  if (!valid(state)) throw new Error('Unsupported or invalid Courses data. No data was changed.');

  // Review log entries older than KEEP_DAYS leave the working data for the course's history file. Nothing
  // reads further back than two weeks; the history file keeps the full record.
  const cutoff = now - KEEP_DAYS * DAY;
  if (state.reviews.some(r => r.at < cutoff)) {
    fs.mkdirSync(folder, { recursive: true });
    const owner = new Map(Object.values(state.items).map(i => [i.id, i.courseId])), known = new Set(state.courses.map(c => c.id)), old = new Map();
    for (const r of state.reviews) {
      if (r.at >= cutoff) continue;
      const home = known.has(owner.get(r.itemId)) ? owner.get(r.itemId) : LOOSE;
      old.set(home, (old.get(home) ?? '') + JSON.stringify(r) + '\n');
    }
    for (const [id, lines] of old) { const fd = fs.openSync(historyFile(id), 'a', 0o600); try { fs.writeFileSync(fd, lines); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
    state.reviews = state.reviews.filter(r => r.at >= cutoff); stale = true;
  }
  if (stale) { fs.mkdirSync(folder, { recursive: true }); save(state); }

  // Settings added by later versions resolve through defaults without a rewrite.
  state.settings = { ...defaults(), ...state.settings, tts: { ...speech.defaults(), ...(state.settings.tts ?? {}) } };

  /** A copy to change. With a course named, only that course's own data is copied; the rest is shared and must not be touched. */
  function draft(courseId) {
    if (!courseId) return structuredClone(state);
    const rest = {}, mine = {};
    for (const [key, value] of Object.entries(state)) if (!OWN.has(key)) rest[key] = value;
    for (const [id, item] of Object.entries(state.items)) if (item.courseId === courseId) mine[id] = item;
    const next = { ...structuredClone(rest), version: state.version, revision: state.revision };
    next.courses = state.courses.map(c => (c.id === courseId ? structuredClone(c) : c));
    next.items = { ...state.items, ...structuredClone(mine) };
    next.reviews = state.reviews.slice();
    return next;
  }
  return {
    file,
    get: () => state,
    /**
     * Apply one change and save it. `courseId` says the change stays inside that course (its outline, its items,
     * new entries in the review log) plus the shared settings and lists; only that course's file is rewritten.
     * Without it everything is copied and compared, which is slower but always right.
     */
    change(update, courseId) {
      const scoped = typeof courseId === 'string' && state.courses.some(c => c.id === courseId) ? courseId : undefined;
      const next = draft(scoped);
      const result = update(next);
      next.revision++;
      fs.mkdirSync(folder, { recursive: true });
      if (scoped && !(next.courses.length === state.courses.length && next.courses.every((c, i) => c.id === state.courses[i].id))) throw new Error('A change to one course added or removed a course.');
      if (scoped && CHECK) {
        const { bodies } = parts(next);
        for (const [id, body] of bodies) if (id !== scoped && saved.get(id) !== JSON.stringify(body)) throw new Error(`A change to course ${scoped} also changed course ${id}.`);
      }
      save(next, scoped);
      state = next;
      return result;
    },
  };
}
module.exports = { openStore, defaults, empty, atomicWrite, KEEP_DAYS };
