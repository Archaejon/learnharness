'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openStore, defaults, KEEP_DAYS } = require('../src/store.cjs');

const DAY = 86400000, NOW = Date.UTC(2026, 11, 7);
const dir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'courses-store-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const item = (id, courseId) => ({ id, courseId, kind: 'vocab', schedule: { state: 0 } });
const review = (itemId, at) => ({ at, itemId, rating: 3, source: 'trainer' });
const old = () => ({
  version: 1, revision: 7, settings: defaults(), bindings: { chat1: { courseId: 'c_a' } }, readings: { r1: { id: 'r1', courseId: 'c_a' } },
  courses: [{ id: 'c_a', title: 'A', modules: [] }, { id: 'c_b', title: 'B', modules: [] }],
  items: { i1: item('i1', 'c_a'), i2: item('i2', 'c_b'), i3: item('i3', 'c_gone') },
  reviews: [review('i3', NOW - 300 * DAY), review('i1', NOW - 200 * DAY), review('i2', NOW - 100 * DAY), review('i1', NOW - 5 * DAY), review('i3', NOW - 2 * DAY), review('i2', NOW - DAY)],
});
const course = (d, id) => JSON.parse(fs.readFileSync(path.join(d, 'course-data', `${id}.json`), 'utf8'));
const lines = (d, id) => fs.readFileSync(path.join(d, 'course-data', `${id}.history.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));

test('a single-file snapshot is split per course, backed up, and its old review log moves to history files', (t) => {
  const d = dir(t), before = JSON.stringify(old());
  fs.writeFileSync(path.join(d, 'courses.json'), before);
  const store = openStore(d, { now: NOW }), s = store.get();
  assert.equal(fs.readFileSync(path.join(d, 'courses.v1.backup.json'), 'utf8'), before, 'the old file is kept unchanged');
  assert.deepEqual(s.courses.map(c => c.id), ['c_a', 'c_b']);
  assert.deepEqual(Object.keys(s.items).sort(), ['i1', 'i2', 'i3']);
  assert.deepEqual(s.reviews.map(r => [r.itemId, r.at]), [['i1', NOW - 5 * DAY], ['i3', NOW - 2 * DAY], ['i2', NOW - DAY]], `only the last ${KEEP_DAYS} days stay in the working data`);
  assert.deepEqual(lines(d, 'c_a'), [review('i1', NOW - 200 * DAY)]);
  assert.deepEqual(lines(d, 'c_b'), [review('i2', NOW - 100 * DAY)]);
  assert.deepEqual(lines(d, '_other'), [review('i3', NOW - 300 * DAY)]);
  const index = JSON.parse(fs.readFileSync(path.join(d, 'courses.json'), 'utf8'));
  assert.equal(index.version, 2); assert.deepEqual(index.order, ['c_a', 'c_b']); assert.equal(index.courses, undefined);
  assert.deepEqual(Object.keys(index.items), ['i3'], 'items of no course stay with the index');
  assert.deepEqual(index.readings, { r1: { id: 'r1', courseId: 'c_a' } }); assert.deepEqual(index.bindings, { chat1: { courseId: 'c_a' } });
  assert.deepEqual(Object.keys(course(d, 'c_a').body.items), ['i1']); assert.equal(course(d, 'c_a').body.reviews.length, 1);
  // Opening again reads the same state and archives nothing twice.
  const again = openStore(d, { now: NOW }).get();
  assert.deepEqual({ ...again, settings: 0 }, { ...s, settings: 0 });
  assert.equal(lines(d, 'c_a').length, 1);
});

test('a change inside one course rewrites only that course; other changes rewrite what differs', (t) => {
  const d = dir(t); fs.writeFileSync(path.join(d, 'courses.json'), JSON.stringify(old()));
  const store = openStore(d, { now: NOW });
  const stamp = id => course(d, id).revision;
  const b0 = stamp('c_b'), earlier = store.get();
  store.change(s => { s.items.i1.schedule.state = 2; s.reviews.push(review('i1', NOW)); s.courses[0].title = 'A2'; }, 'c_a');
  assert.equal(stamp('c_b'), b0); assert.equal(course(d, 'c_a').body.items.i1.schedule.state, 2); assert.equal(course(d, 'c_a').body.reviews.length, 2);
  assert.equal(earlier.items.i1.schedule.state, 0, 'the state handed out earlier is not changed underneath its holder');
  assert.equal(earlier.courses[0].title, 'A');
  // Test runs catch a change that names one course and touches another (the saved files stay right).
  assert.throws(() => store.change(s => { s.items.i2.note = 'x'; }, 'c_a'), /also changed course c_b/);
  delete store.get().items.i2.note;
  assert.throws(() => store.change(s => { s.courses.pop(); }, 'c_a'), /added or removed a course/);
  assert.throws(() => store.change(() => { throw new Error('no'); }, 'c_a'), /no/);
  store.change(s => { s.settings.newPerDay = 5; });
  assert.equal(stamp('c_b'), b0, 'an unchanged course is not rewritten by a general change');
  store.change(s => { s.items.i2.courseId = 'c_a'; });
  const reopened = openStore(d, { now: NOW }).get();
  assert.equal(reopened.items.i2.courseId, 'c_a'); assert.equal(reopened.items.i1.schedule.state, 2); assert.equal(reopened.settings.newPerDay, 5);
  assert.equal(reopened.revision, store.get().revision);
});

test('new and deleted courses, and a stop between two file writes', (t) => {
  const d = dir(t); fs.writeFileSync(path.join(d, 'courses.json'), JSON.stringify(old()));
  const store = openStore(d, { now: NOW });
  store.change(s => { s.courses.push({ id: 'c_c', title: 'C', modules: [] }); s.items.i9 = item('i9', 'c_c'); });
  assert.equal(course(d, 'c_c').body.course.title, 'C');
  store.change(s => { s.courses = s.courses.filter(c => c.id !== 'c_b'); delete s.items.i2; s.reviews = s.reviews.filter(r => r.itemId !== 'i2'); });
  assert.equal(fs.existsSync(path.join(d, 'course-data', 'c_b.json')), false); assert.equal(fs.existsSync(path.join(d, 'course-data', 'c_b.history.jsonl')), false);
  assert.deepEqual(openStore(d, { now: NOW }).get().courses.map(c => c.id), ['c_a', 'c_c']);
  // i1 moved from A to C, but only C's file was written before the stop: the later write wins and A is repaired.
  const c = course(d, 'c_c'); c.revision = 99; c.body.items.i1 = { ...item('i1', 'c_c'), moved: true };
  fs.writeFileSync(path.join(d, 'course-data', 'c_c.json'), JSON.stringify(c));
  assert.equal(openStore(d, { now: NOW }).get().items.i1.moved, true);
  assert.equal(course(d, 'c_a').body.items.i1, undefined);
  fs.rmSync(path.join(d, 'course-data', 'c_a.json'));
  assert.throws(() => openStore(d, { now: NOW }), /incomplete .*c_a\.json: missing.*No data was changed/);
});
