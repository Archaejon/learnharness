'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { activate } = require('../src/backend.cjs');
const { buildLayer, parseBeyond } = require('../src/graphlayer.cjs');
const { fakeHost, outline, unitPlan } = require('./helpers.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the learner layer: outline dots by state, lesson sessions, and the look-beyond request', async t => {
  const host = fakeHost(t); const layers = [];
  host.ctx.learning.setGraphLayer = (id, layer) => layers.push({ id, layer });
  let reply = null;
  host.ctx.inference.complete = async request => { reply.request = request; return { stopReason: 'stop', content: [{ type: 'text', text: reply.text }] }; };
  activate(host.ctx);
  const created = await host.call('create-course', { goal: 'Damascene Arabic' });
  host.sessions.push({ id: 'chat_intake', title: created.title });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_intake' });
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  await tick();
  await host.finish(host.pendingTask('plan-unit-v1').id, 'succeeded', unitPlan());
  await wait(500);
  const latest = () => layers.at(-1).layer;
  assert.equal(layers.at(-1).id, 'courses');
  let state = await host.call('get-state');
  const course = state.courses[0], units = course.modules.flatMap(m => m.units), first = units[0];
  const node = id => latest().nodes.find(n => n.id === id);
  assert.equal(node(first.id).state, 'next', 'the unit in hand is the frontier');
  assert.equal(node(first.id).region.id, `course:${course.id}`);
  assert.deepEqual(node(units[1].id).after, [first.id], 'units follow one another');
  const later = units.find(u => u.id !== first.id && !u.mastered);
  assert.equal(node(later.id).state, 'ahead');
  for (const u of units.filter(x => x.mastered)) assert.equal(node(u.id).state, 'before', 'known before the course');
  assert.equal(node(first.lessons[0].id).state, 'next');
  assert.deepEqual(node(first.lessons[0].id).after, [first.id]);
  assert.equal(node(first.lessons[1].id).state, 'ahead');
  assert.deepEqual(latest().sessions, {});
  assert.deepEqual(latest().actions.map(a => [a.operation, a.toggle, a.label]), [['connect-courses', 'ahead', 'Connect my courses'], ['suggest-beyond', 'beyond', 'Look beyond my courses']]);

  // A unit marked as already known is "known before the course" and shows no lessons.
  await host.call('set-unit-mastered', { unitId: later.id, mastered: true });
  await wait(500);
  assert.equal(node(later.id).state, 'before');

  // Looking beyond: topics outside the outline become faint dots beside the unit they adjoin.
  reply = { text: 'Here you go:\n```json\n{"courses":[{"course":1,"topics":[{"title":"Levantine proverbs","why":"Everyday speech leans on them.","near":1},{"title":"' + first.title + '","why":"dup","near":1},{"title":"MSA news register","why":"What you hear on the radio.","near":99}]}]}\n```' };
  const result = await host.call('suggest-beyond');
  assert.deepEqual(result, { courses: 1, topics: 2 });
  assert.match(reply.request.context.messages[0].content, /## Course 1: [\s\S]*Outline:\n1\. /);
  await wait(500);
  const beyond = latest().nodes.filter(n => n.state === 'beyond');
  assert.deepEqual(beyond.map(n => n.label), ['Levantine proverbs', 'MSA news register']);
  assert.deepEqual(beyond[0].after, [first.id]); assert.equal(beyond[1].after, undefined);
  assert.equal(latest().status, undefined, 'the progress line is cleared');
  reply = { text: 'no json here' };
  await assert.rejects(host.call('suggest-beyond'), /did not return a list/);

  // Connecting: the model's prerequisites replace "the unit before it"; loops and unknown labels are dropped.
  const order = units.map(u => u.id);
  reply = { text: '{"units":[{"unit":"1.1","requires":[]},{"unit":"1.2","requires":["1.1","1.2","9.9"]},{"unit":"Unit 1.3","requires":["1.1"]},{"unit":"1.1","requires":["1.3"]}]}' };
  assert.deepEqual(await host.call('connect-courses'), { units: 3, across: 0 });
  assert.match(reply.request.context.messages[0].content, /## Course 1: [\s\S]*\n1\.1 [^\n]+: /);
  await wait(500);
  assert.equal(node(order[0]).after, undefined, 'a unit that starts a strand hangs from nothing');
  assert.deepEqual(node(order[1]).after, [order[0]]);
  assert.deepEqual(node(order[2]).after, [order[0]], 'a strand of its own, not chained to the unit before');
  assert.equal(latest().actions[0].label, 'Reconnect my courses');
  reply = { text: '{"units":[{"unit":"1.1","requires":[]}]}' };
  await assert.rejects(host.call('connect-courses'), /left most units out/);
});

test('the learner layer: a finished lesson is known when every target was secure, shaky otherwise', () => {
  const lesson = (id, outcomes) => ({ id, title: id, goal: 'g', status: 'done', session: { chatId: `chat_${id}` }, targets: outcomes.map((_, i) => ({ id: `t${i}`, label: `target ${i}` })), outcome: { targets: outcomes.map((outcome, i) => ({ targetId: `t${i}`, outcome })) } });
  const unit = { id: 'u_1', title: 'Unit', summary: '', objectives: ['o'], mastered: false, plan: { status: 'ready' }, quiz: { attempts: [], questions: [], waived: false }, lessons: [lesson('l_a', ['secure', 'secure']), lesson('l_b', ['secure', 'shaky']), { id: 'l_c', title: 'c', goal: '', status: 'todo', targets: [], outcome: null, session: null }] };
  const state = { courses: [{ id: 'c_1', title: 'Course', goal: 'g', subject: 'general', status: 'active', modules: [{ id: 'm_1', title: 'M', units: [unit] }] }, { id: 'c_2', title: 'Words', status: 'list', modules: [] }, { id: 'c_3', title: 'Old', status: 'active', archived: true, modules: [{ id: 'm', title: 'M', units: [unit] }] }] };
  const layer = buildLayer(state, { busy: 'Working…' });
  assert.deepEqual(layer.sessions, { chat_l_a: 'known', chat_l_b: 'shaky' });
  assert.deepEqual(layer.nodes.map(n => [n.id, n.state]), [['u_1', 'next'], ['l_a', 'known'], ['l_b', 'shaky'], ['l_c', 'next']]);
  assert.deepEqual(layer.nodes.map(n => n.sessions), [undefined, ['chat_l_a'], ['chat_l_b'], undefined], 'taught lessons are tied to their sessions');
  assert.match(layer.nodes[2].detail, /Not secure yet: target 1/);
  assert.equal(layer.status, 'Working…');
  assert.throws(() => parseBeyond('{"courses":[]}', state.courses), /nothing usable/);
});
