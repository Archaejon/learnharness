'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const domain = require('../src/domain.cjs');
const { normalizeAnswer, typedMatches } = require('../src/answers.cjs');
const { empty } = require('../src/store.cjs');
const { outline, unitPlan } = require('./helpers.cjs');

const DAY = 86400000;
function course(state, now = Date.UTC(2026, 11, 1, 12)) {
  const c = { id: 'c1', title: 't', goal: 'g', subject: 'general', status: 'intake', createdAt: now, updatedAt: now, intakeChatId: 'chat_i', profile: '', notes: [], modules: [] };
  state.courses.push(c); domain.applyOutline(c, outline(), now);
  return c;
}

test('typed answers ignore case, punctuation, pointing and transliteration marks, but not letters', () => {
  assert.equal(normalizeAnswer('  Kətab!  '), 'kətab'.normalize('NFKD').replace(/[̀-ͯ]/g, ''));
  assert.equal(normalizeAnswer('كَتَبَ؟'), 'كتب');
  assert.equal(normalizeAnswer('שָׁלוֹם'), 'שלום');
  assert.equal(normalizeAnswer('ʾəža'), normalizeAnswer("'əza"));
  assert.equal(typedMatches(['bēti'], 'Beti.'), true);
  assert.equal(typedMatches(['بيتي'], 'بَيْتِي'), true);
  assert.equal(typedMatches(['بيتي'], 'بيتك'), false);
  assert.equal(typedMatches(['x'], '   '), false, 'a blank answer never matches');
  assert.equal(typedMatches(['ـ'], ''), false);
});

test('next action walks units in order and respects mastered, quiz and waiver', () => {
  const state = empty(), c = course(state), now = Date.now();
  const [u1, u2] = c.modules[0].units, u3 = c.modules[1].units[0];
  assert.deepEqual(domain.nextAction(c), { type: 'plan', unitId: u1.id, failed: false });
  u1.plan = { status: 'planning' };
  assert.deepEqual(domain.nextAction(c), { type: 'planning', unitId: u1.id });
  domain.applyUnitPlan(u1, unitPlan(), now);
  assert.deepEqual(domain.nextAction(c), { type: 'lesson', unitId: u1.id, lessonId: u1.lessons[0].id, resume: false });
  u1.lessons[0].status = 'skipped'; u1.lessons[1].status = 'done';
  assert.equal(domain.unitStatus(u1), 'quiz');
  assert.deepEqual(domain.nextAction(c), { type: 'quiz', unitId: u1.id });
  u1.quiz.waived = true;
  assert.equal(domain.unitStatus(u1), 'complete');
  assert.deepEqual(domain.nextAction(c), { type: 'plan', unitId: u2.id, failed: false });
  domain.applyUnitPlan(u2, unitPlan(), now);
  for (const l of u2.lessons) l.status = 'done';
  u2.quiz.attempts.push({ passed: true });
  assert.equal(u3.mastered, true);
  assert.deepEqual(domain.nextAction(c), { type: 'complete' });
  assert.deepEqual(domain.progress(c), { unitsTotal: 3, unitsDone: 3, lessonsTotal: 4, lessonsDone: 4 });
});

test('the outline is locked once a lesson has started', () => {
  const state = empty(), c = course(state);
  domain.applyUnitPlan(c.modules[0].units[0], unitPlan(), Date.now());
  domain.applyOutline(c, outline({ title: 'Again' }), Date.now());
  assert.equal(c.title, 'Again'); assert.equal(c.modules[0].units[0].lessons.length, 0, 'replacing the outline discards unstarted plans');
  domain.applyUnitPlan(c.modules[0].units[0], unitPlan(), Date.now());
  c.modules[0].units[0].lessons[0].status = 'active';
  assert.throws(() => domain.applyOutline(c, outline(), Date.now()), /already started/);
  assert.throws(() => domain.applyOutline({ modules: [] }, outline({ modules: [{ title: 'M', units: [{ title: 'U', objectives: ['o'], mastered: true }] }] }), 0), /leaves nothing to teach/);
});

test('due items: most overdue first, capped by the warm-up setting, never from the lesson itself', () => {
  const state = empty(), c = course(state), now = Date.UTC(2026, 11, 20, 12);
  const unit = c.modules[0].units[0];
  domain.applyUnitPlan(unit, unitPlan(), now);
  const [l1, l2] = unit.lessons;
  const add = (lessonId, prompt, taughtDaysAgo) => {
    const at = now - taughtDaysAgo * DAY;
    const item = domain.newItem({ courseId: c.id, unitId: unit.id, lessonId }, { kind: 'fact', prompt, answer: 'a' }, 'item', at);
    state.items[item.id] = item; domain.rateItem(state, item.id, 3, at, 'taught');
    return item;
  };
  add(l1.id, 'old', 10); add(l1.id, 'older', 15); add(l1.id, 'fresh', 0); add(l2.id, 'own', 12);
  assert.deepEqual(domain.dueItems(state, c.id, now, { excludeLessonId: l2.id }).map(i => i.prompt), ['older', 'old']);
  state.settings.warmupItems = 1;
  const brief = domain.buildLessonBrief(state, l2.id, now);
  assert.deepEqual(Object.keys(brief.reviews), ['R1']);
  assert.match(brief.text, /- R1 \[fact\] older ⇒ a \(last seen 15 days ago\)/);
  assert.doesNotMatch(brief.text, /R2/);
  state.settings.warmupItems = 0;
  assert.match(domain.buildLessonBrief(state, l2.id, now).text, /Review items due now\nNone\./);
  // A suspended item is never due.
  Object.values(state.items).find(i => i.prompt === 'older').suspended = true;
  assert.deepEqual(domain.dueItems(state, c.id, now).map(i => i.prompt), ['own', 'old']);
});

test('a good review pushes an item further out than a hard one, and a failed one brings it back', () => {
  const state = empty(), c = course(state), t0 = Date.UTC(2026, 11, 1, 12);
  const make = () => { const item = domain.newItem({ courseId: c.id, unitId: 'u', lessonId: 'l' }, { kind: 'fact', prompt: 'p', answer: 'a' }, 'item', t0); state.items[item.id] = item; domain.rateItem(state, item.id, 3, t0, 'taught'); return item; };
  const a = make(), b = make(), d = make();
  const later = t0 + 3 * DAY;
  domain.rateItem(state, a.id, 3, later, 'lesson'); domain.rateItem(state, b.id, 2, later, 'lesson'); domain.rateItem(state, d.id, 1, later, 'lesson');
  assert.ok(state.items[a.id].schedule.scheduled_days > state.items[b.id].schedule.scheduled_days);
  assert.ok(state.items[b.id].schedule.scheduled_days >= state.items[d.id].schedule.scheduled_days);
  assert.equal(state.items[d.id].schedule.lapses, 1);
  assert.equal(state.reviews.length, 6);
});

test('an earlier-session digest is bounded and survives odd records', () => {
  assert.equal(domain.sessionDigest(null), '');
  assert.equal(domain.sessionDigest({ title: 'x' }), '');
  const messages = [];
  for (let i = 0; i < 400; i++) {
    messages.push({ role: 'assistant', content: [{ type: 'toolCall', id: `q${i}`, name: 'quiz', arguments: { nodeId: 'n', question: `Question number ${i} `.repeat(20) } }] });
    messages.push({ role: 'toolResult', toolCallId: `q${i}`, toolName: 'quiz', isError: false, details: i % 2 ? { correct: true } : { dontKnow: true } });
  }
  messages.push({ role: 'toolResult', toolCallId: 'orphan', toolName: 'quiz', isError: false, details: 'not an object' });
  const digest = domain.sessionDigest({ title: 'Long', createdAt: '2026-11-01T00:00:00Z', messages }, 5000);
  assert.ok(digest.length <= 5000);
  assert.match(digest, /→ didn't know/); assert.match(digest, /digest truncated/);
});
