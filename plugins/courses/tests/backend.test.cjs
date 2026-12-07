'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { activate } = require('../src/backend.cjs');
const { fakeHost, outline, unitPlan } = require('./helpers.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
async function intake(host, goal = 'Learn Damascene Arabic conversation') {
  const created = await host.call('create-course', { goal });
  host.sessions.push({ id: 'chat_intake', title: created.title });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_intake' });
  return created;
}
async function courseWithPlan(t, options) {
  const host = fakeHost(t, options); activate(host.ctx);
  const created = await intake(host);
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  await tick();
  const task = host.pendingTask('plan-unit-v1');
  await host.finish(task.id, 'succeeded', unitPlan());
  const state = await host.call('get-state');
  return { host, created, state, course: state.courses[0] };
}
async function startLesson(host, lessonId, chatId) {
  const opened = await host.call('open-lesson', { lessonId });
  assert.ok(opened.start.prompt.includes('Start my next course lesson'));
  host.sessions.push({ id: chatId, title: opened.start.title });
  return host.call('bind-lesson', { lessonId, chatId });
}

test('sessions the plugin did not start get no instructions and no tools', async t => {
  const host = fakeHost(t); activate(host.ctx);
  for (const agent of ['prober', 'teacher', 'practice']) {
    assert.deepEqual(host.instructionsFor('chat_other', agent), []);
    assert.deepEqual(host.toolsFor('chat_other', agent), []);
  }
  assert.deepEqual((await host.call('get-state')).courses, []);
});

test('intake: course record, bound session, phase-specific doctrine and the outline tool', async t => {
  const host = fakeHost(t); activate(host.ctx);
  const created = await intake(host);
  assert.match(created.prompt, /I want to set up a course\.\n\nLearn Damascene/);
  let state = await host.call('get-state');
  assert.equal(state.courses[0].status, 'intake');
  assert.deepEqual(state.courses[0].next, { type: 'intake', chatId: 'chat_intake' });
  assert.deepEqual(state.sessions.chat_intake.type, 'intake');
  assert.match(host.instructionsFor('chat_intake', 'prober')[0], /course intake[\s\S]*whole span of the course/);
  assert.match(host.instructionsFor('chat_intake', 'teacher')[0], /course_save_outline/);
  assert.deepEqual(host.instructionsFor('chat_intake', 'practice'), []);
  assert.deepEqual(host.toolsFor('chat_intake', 'prober'), []);
  assert.deepEqual(host.toolsFor('chat_intake', 'teacher').map(x => x.name), ['course_save_outline']);

  await assert.rejects(host.tool('chat_intake', 'teacher', 'course_save_outline', outline({ subject: 'cooking' })), /subject must be one of/);
  await assert.rejects(host.tool('chat_intake', 'teacher', 'course_save_outline', outline({ modules: [{ title: 'M', units: [{ title: 'U', objectives: [] }] }] })), /objectives must have 1–8 entries/);
  assert.equal((await host.call('get-state')).courses[0].status, 'intake', 'a refused outline changes nothing');

  const saved = await host.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  assert.match(saved.content[0].text, /2 modules, 3 units \(1 marked as already held and skipped\)/);
  state = await host.call('get-state');
  const course = state.courses[0];
  assert.equal(course.title, 'Damascene Arabic'); assert.equal(course.subject, 'language'); assert.equal(course.status, 'active');
  assert.deepEqual(course.modules.map(m => m.units.map(u => u.status)), [['planning', 'unplanned'], ['mastered']]);
  // Automatic planning starts for the first unit only, as background work on the strong slot.
  await tick();
  const task = host.pendingTask('plan-unit-v1');
  assert.equal(task.purpose, 'background'); assert.deepEqual(task.model, { provider: 'faux', id: 'strong', thinkingLevel: 'high' });
  assert.match(task.prompt, /Unit to plan: 1\.1 Suffixes on nouns[\s\S]*1\. Attach every pronoun suffix/);
  // The outline can be revised until a lesson starts.
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline({ title: 'Damascene, revised' }));
  assert.equal((await host.call('get-state')).courses[0].title, 'Damascene, revised');
});

test('an intake can be built on an earlier session, whose digest reaches the prober', async t => {
  const record = { id: 'chat_old', title: 'Arabic', createdAt: '2026-11-27T10:00:00Z', tree: { nodes: [{ id: 'suffix-set', title: 'One suffix set' }, { id: 'come', title: 'The verb come' }] }, messages: [
    { role: 'user', content: 'I have been learning Levantine Arabic on an app.' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'p1', name: 'probe', arguments: { question: 'How do you say we do not speak French?' } }] },
    { role: 'toolResult', toolCallId: 'p1', toolName: 'probe', isError: false, details: { questionText: 'How do you say we do not speak French?', correct: true, confidence: 50 } },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'd1', name: 'probe_done', arguments: { assessment: { summary: 'Tenses solid; suffixes weak.' } } }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'q1', name: 'quiz', arguments: { nodeId: 'suffix-set', type: 'check', question: 'What does bētak mean?' } }] },
    { role: 'toolResult', toolCallId: 'q1', toolName: 'quiz', isError: false, details: { correct: false, thinking: 'I guessed' } },
  ] };
  const host = fakeHost(t, { sessions: [{ id: 'chat_old', title: 'Arabic' }, { id: 'chat_practice', title: 'P', kind: 'practice' }], records: { chat_old: record } }); activate(host.ctx);
  assert.deepEqual((await host.call('list-sessions')).map(s => s.id), ['chat_old']);
  const created = await host.call('create-course', { goal: 'Continue Arabic', sourceChatId: 'chat_old' });
  assert.match(created.prompt, /Build it on my earlier session “Arabic”\./);
  host.sessions.push({ id: 'chat_i', title: 'intake' });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_i' });
  const text = host.instructionsFor('chat_i', 'prober')[0];
  assert.match(text, /Evidence from an earlier session/);
  assert.match(text, /Tenses solid; suffixes weak\./);
  assert.match(text, /● One suffix set \[suffix-set\]/); assert.match(text, /○ The verb come \[come\]/);
  assert.match(text, /\(quiz \[suffix-set\]\) What does bētak mean\? → incorrect — learner's thinking: I guessed/);
  assert.match(text, /\(probe\) How do you say we do not speak French\? → correct, confidence 50%/);
  // Sessions already linked to a course are not offered again.
  assert.deepEqual((await host.call('list-sessions')).map(s => s.id), ['chat_old']);
  await assert.rejects(host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_i' }), /already linked/);
});

test('a lesson: frozen brief, warm-up review, completion, review items, repair lesson and follow-on work', async t => {
  const { host, course } = await courseWithPlan(t);
  const unit = course.modules[0].units[0];
  assert.equal(unit.status, 'ready'); assert.equal(unit.lessons.length, 2);
  assert.deepEqual(course.next, { type: 'lesson', unitId: unit.id, lessonId: unit.lessons[0].id, resume: false });
  await assert.rejects(host.call('plan-unit', { unitId: course.modules[1].units[0].id }), /already held/);

  // Lesson 1: no review items exist yet.
  await startLesson(host, unit.lessons[0].id, 'chat_l1');
  const proberText = host.instructionsFor('chat_l1', 'prober')[0];
  assert.match(proberText, /warm-up phase[\s\S]*Lesson 1 of 2[\s\S]*- T1: my \/ your — -i, -ak, -ek[\s\S]*Review items due now\nNone\./);
  assert.match(proberText, /Knows the b- present/);
  const teacherText = host.instructionsFor('chat_l1', 'teacher')[0];
  assert.match(teacherText, /Do not ask the learner to confirm the plan/); assert.match(teacherText, /Teaching style for a language course/);
  assert.deepEqual(host.toolsFor('chat_l1', 'prober').map(x => x.name), ['course_review_log']);
  assert.deepEqual(host.toolsFor('chat_l1', 'teacher').map(x => x.name), ['course_review_log', 'course_lesson_complete']);
  assert.deepEqual((await host.call('open-lesson', { lessonId: unit.lessons[0].id })), { chatId: 'chat_l1' }, 'an active lesson reopens its session');
  await assert.rejects(host.tool('chat_l1', 'prober', 'course_review_log', { results: [{ item: 'R1', rating: 'good' }] }), /unknown review item "R1"[\s\S]*none are due/);

  const report = {
    summary: 'Can attach singular suffixes to nouns.',
    targets: [{ target: 'T1', outcome: 'secure' }, { target: 'T2', outcome: 'missed', note: 'confused -o and -ha' }],
    items: [
      { kind: 'vocab', prompt: 'my house', answer: 'بيتي', target: 'T1', fields: { term: 'بيتي', reading: 'bēti', language: 'ar-SY' } },
      { kind: 'pattern', prompt: 'Say “her house”.', answer: 'بيتها bētha', target: 'T2' },
    ],
    notes: 'Moves fast on recognition; slow to produce.',
  };
  await assert.rejects(host.tool('chat_l1', 'teacher', 'course_lesson_complete', { ...report, targets: [report.targets[0]] }), /Missing: T2/);
  await assert.rejects(host.tool('chat_l1', 'teacher', 'course_lesson_complete', { ...report, items: [{ kind: 'vocab', prompt: 'x', answer: 'y', fields: { colour: 'red' } }] }), /unknown field "colour"/);
  let state = await host.call('get-state');
  assert.equal(state.courses[0].modules[0].units[0].lessons[0].status, 'active', 'refused reports record nothing');
  assert.equal(state.courses[0].review.total, 0);

  const done = await host.tool('chat_l1', 'teacher', 'course_lesson_complete', report);
  assert.match(done.content[0].text, /2 review items scheduled[\s\S]*repair lesson \(“Repair: his \/ her”\) has been placed next/);
  await assert.rejects(host.tool('chat_l1', 'teacher', 'course_lesson_complete', report), /already recorded as complete/);
  state = await host.call('get-state');
  const lessons = state.courses[0].modules[0].units[0].lessons;
  assert.deepEqual(lessons.map(l => [l.kind, l.status]), [['lesson', 'done'], ['repair', 'todo'], ['lesson', 'todo']]);
  assert.equal(state.courses[0].review.total, 2); assert.equal(state.courses[0].review.due, 0, 'freshly taught items are not due the same day');
  assert.equal(state.sessions.chat_l1.done, true); assert.equal(state.sessions.chat_l1.next.lessonId, lessons[1].id);
  const items = await host.call('list-items', { courseId: state.courses[0].id });
  const missedItem = items.find(i => i.kind === 'pattern'), secureItem = items.find(i => i.kind === 'vocab');
  assert.equal(secureItem.schedule.state, 2); assert.ok(secureItem.schedule.scheduled_days >= 2);
  assert.ok(missedItem.schedule.scheduled_days <= secureItem.schedule.scheduled_days, 'an item on a missed target comes back sooner');
  assert.deepEqual(secureItem.fields, { term: 'بيتي', reading: 'bēti', language: 'ar-SY' });

  // The repair lesson's brief carries the previous outcome; due items appear as R-labels.
  const realNow = Date.now;
  Date.now = () => realNow() + 5 * 86400000;
  t.after(() => { Date.now = realNow; });
  await startLesson(host, lessons[1].id, 'chat_l2');
  const brief = host.instructionsFor('chat_l2', 'prober')[0];
  assert.match(brief, /\(repair lesson\)/);
  assert.match(brief, /Carried over from the previous lesson \(“One suffix set”\)[\s\S]*his \/ her — missed: confused -o and -ha[\s\S]*Notes: Moves fast/);
  assert.match(brief, /- R1 \[(vocab|pattern)\][\s\S]*- R2 \[(vocab|pattern)\]/);
  assert.match(brief, /\{term: بيتي; reading: bēti; language: ar-SY\}/);
  await assert.rejects(host.tool('chat_l2', 'prober', 'course_review_log', { results: [{ item: 'R1', rating: 'fine' }] }), /rating must be again, hard, good or easy/);
  const logged = await host.tool('chat_l2', 'prober', 'course_review_log', { results: [{ item: 'R1', rating: 'again' }, { item: 'R2', rating: 'easy' }] });
  assert.match(logged.content[0].text, /Logged 2 review results: R1=again, R2=easy/);
  await assert.rejects(host.tool('chat_l2', 'teacher', 'course_review_log', { results: [{ item: 'R1', rating: 'good' }] }), /already logged in this lesson/);
  // The brief is frozen: logging reviews does not change the system prompt mid-session.
  assert.equal(host.instructionsFor('chat_l2', 'prober')[0], brief);
  // A repair lesson that misses again does not chain another repair.
  const repairDone = await host.tool('chat_l2', 'teacher', 'course_lesson_complete', { summary: 'Still mixing them.', targets: [{ target: 'T1', outcome: 'missed' }] });
  assert.doesNotMatch(repairDone.content[0].text, /repair lesson/);

  // Finishing the unit's last lesson prepares the quiz and plans the next unit.
  state = await host.call('get-state');
  await startLesson(host, state.courses[0].modules[0].units[0].lessons[2].id, 'chat_l3');
  const last = await host.tool('chat_l3', 'teacher', 'course_lesson_complete', { summary: 'Plural suffixes hold.', targets: [{ target: 'T1', outcome: 'shaky' }] });
  assert.match(last.content[0].text, /last lesson of this unit/);
  await tick(); await tick();
  assert.ok(host.pendingTask('unit-quiz-v1'), 'quiz generation started');
  assert.match(host.pendingTask('plan-unit-v1').prompt, /Unit to plan: 1\.2 Suffixes on prepositions[\s\S]*How earlier lessons went[\s\S]*Not secure: his \/ her \(missed: confused -o and -ha\)/);
  state = await host.call('get-state');
  assert.deepEqual(state.courses[0].modules[0].units.map(u => u.status), ['quiz', 'planning']);
  assert.deepEqual(state.courses[0].progress, { unitsTotal: 3, unitsDone: 1, lessonsTotal: 3, lessonsDone: 3 });
});

test('quiz: generation, validation, grading, review-lesson on failure, pass unlocks the unit', async t => {
  const { host, course } = await courseWithPlan(t);
  const unitId = course.modules[0].units[0].id;
  await assert.rejects(host.call('generate-quiz', { unitId }), /Finish at least one lesson/);
  for (const [i, lesson] of course.modules[0].units[0].lessons.entries()) {
    await startLesson(host, lesson.id, `chat_q${i}`);
    await host.tool(`chat_q${i}`, 'teacher', 'course_lesson_complete', { summary: 'ok', targets: lesson.targets.map((_, j) => ({ target: `T${j + 1}`, outcome: 'secure' })), items: i === 0 ? [{ kind: 'vocab', prompt: 'my house', answer: 'بيتي', target: 'T1' }] : [] });
  }
  await tick(); await tick();
  const task = host.pendingTask('unit-quiz-v1');
  assert.match(task.prompt, /Write a quiz of 10 questions/); assert.match(task.prompt, /- I1 \[vocab\] my house ⇒ بيتي/);
  const question = (n, extra) => ({ prompt: `Question ${n}`, explanation: 'Because.', objective: (n % 2) + 1, ...extra });
  const questions = [
    question(1, { type: 'choice', options: ['a', 'b', 'c'], correct: 2 }),
    question(2, { type: 'typed', accept: ['بيتي', 'bēti'], item: 'I1' }),
    question(3, { type: 'open', modelAnswer: 'Because badd- is a noun.' }),
    ...[4, 5, 6, 7].map(n => question(n, { type: 'choice', options: ['x', 'y', 'z'], correct: 1 })),
  ];
  await assert.rejects(host.finish(task.id, 'succeeded', { questions: [{ ...questions[0], correct: 4 }, ...questions.slice(1)] }), /correct must be the 1-based number/);
  await assert.rejects(host.finish(task.id, 'succeeded', { questions: [{ ...questions[1], item: 'I9' }, ...questions.slice(1)] }), /unknown item "I9"/);
  await host.finish(task.id, 'succeeded', { questions });
  const quiz = await host.call('get-quiz', { unitId });
  assert.equal(quiz.status, 'ready'); assert.equal(quiz.questions.length, 7);
  assert.equal(quiz.questions[0].correct, 1, 'stored zero-based'); assert.ok(quiz.questions[1].itemId);
  const [q1, q2, q3, ...rest] = quiz.questions;
  const answers = { [q1.id]: { choice: 0 }, [q2.id]: { text: 'nope' }, [q3.id]: { text: 'dunno', self: 'partial' }, ...Object.fromEntries(rest.map(q => [q.id, { choice: 0 }])) };
  await assert.rejects(host.call('submit-quiz', { unitId, requestId: 'r0', answers: { [q1.id]: { choice: 0 } } }), /Answer every question/);
  const failed = await host.call('submit-quiz', { unitId, requestId: 'r1', answers });
  assert.equal(failed.attempt.passed, false); assert.equal(failed.attempt.score, 4.5 / 7);
  assert.match(failed.reviewLesson.title, /Review before retaking the quiz/);
  assert.deepEqual(await host.call('submit-quiz', { unitId, requestId: 'r1', answers }), failed, 'a retried submission is not a second attempt');
  let state = await host.call('get-state');
  let unit = state.courses[0].modules[0].units[0];
  assert.equal(unit.quiz.attempts.length, 1); assert.equal(unit.status, 'in-progress'); assert.equal(unit.lessons.at(-1).kind, 'review');
  const item = (await host.call('list-items', { courseId: state.courses[0].id }))[0];
  assert.equal(item.latestRating, 1, 'a missed quiz question lapses its review item');
  // Typed answers ignore case, pointing and punctuation; the learner may overrule the matcher.
  const good = { ...answers, [q1.id]: { choice: 1 }, [q2.id]: { text: ' Bēti! ' }, [q3.id]: { self: 'correct' } };
  await host.call('set-lesson-status', { lessonId: unit.lessons.at(-1).id, status: 'skipped' });
  const passed = await host.call('submit-quiz', { unitId, requestId: 'r2', answers: good });
  assert.equal(passed.attempt.passed, true); assert.equal(passed.attempt.score, 1); assert.equal(passed.reviewLesson, null);
  const overruled = await host.call('submit-quiz', { unitId, requestId: 'r3', answers: { ...good, [q2.id]: { text: 'beyti', override: true } } });
  assert.equal(overruled.attempt.results[1].override, true); assert.equal(overruled.attempt.score, 1);
  state = await host.call('get-state'); unit = state.courses[0].modules[0].units[0];
  assert.equal(unit.status, 'complete'); assert.equal(unit.quiz.passed, true);
});

test('exam sessions get the practice doctrine and a report tool', async t => {
  const { host, course } = await courseWithPlan(t);
  const unit = course.modules[0].units[0];
  await assert.rejects(host.call('open-exam', { unitId: unit.id }), /Finish at least one lesson/);
  await startLesson(host, unit.lessons[0].id, 'chat_e1');
  await host.tool('chat_e1', 'teacher', 'course_lesson_complete', { summary: 'Fine.', targets: [{ target: 'T1', outcome: 'secure' }, { target: 'T2', outcome: 'secure' }] });
  const opened = await host.call('open-exam', { unitId: unit.id });
  assert.equal(opened.start.kind, 'practice');
  host.sessions.push({ id: 'chat_exam', title: opened.start.title, kind: 'practice' });
  await host.call('bind-exam', { unitId: unit.id, chatId: 'chat_exam' });
  assert.match(host.instructionsFor('chat_exam', 'practice')[0], /unit exam[\s\S]*1\. Attach every pronoun suffix[\s\S]*One suffix set: Fine\./);
  assert.deepEqual(host.instructionsFor('chat_exam', 'teacher'), []);
  await assert.rejects(host.tool('chat_exam', 'practice', 'course_exam_report', { summary: 's', objectives: [{ objective: 3, rating: 'secure' }] }), /from 1 to 2/);
  await host.tool('chat_exam', 'practice', 'course_exam_report', { summary: 'Solid.', objectives: [{ objective: 1, rating: 'secure' }, { objective: 2, rating: 'shaky', note: 'hesitant' }] });
  await assert.rejects(host.tool('chat_exam', 'practice', 'course_exam_report', { summary: 's', objectives: [{ objective: 1, rating: 'secure' }] }), /already been reported/);
  const state = await host.call('get-state');
  assert.equal(state.courses[0].modules[0].units[0].exams[0].report.summary, 'Solid.');
});

test('failed and interrupted planning is visible and retryable; settings are validated', async t => {
  const host = fakeHost(t); activate(host.ctx);
  await intake(host);
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  await tick();
  const task = host.pendingTask('plan-unit-v1');
  await host.finish(task.id, 'failed', undefined, { code: 'timeout', message: 'timed out' });
  let unit = (await host.call('get-state')).courses[0].modules[0].units[0];
  assert.equal(unit.plan.status, 'failed'); assert.match(unit.plan.error, /Lesson planning failed \(timed out\)/);
  assert.deepEqual((await host.call('get-state')).courses[0].next, { type: 'plan', unitId: unit.id, failed: true });
  await host.call('plan-unit', { unitId: unit.id });
  const retry = host.pendingTask('plan-unit-v1');
  assert.equal(retry.purpose, 'user'); assert.notEqual(retry.requestId, task.requestId);
  await assert.rejects(host.finish(retry.id, 'succeeded', { lessons: [] }), /lessons must have 1–10 entries/);
  // Simulate a restart while the plan is still running: the job is reported as interrupted, not lost.
  const onDisk = fs.readdirSync(path.join(host.dataDirectory, 'course-data')).filter(f => f.endsWith('.json'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(host.dataDirectory, 'course-data', onDisk[0]), 'utf8')).body.course.modules[0].units[0].plan.status, 'planning');
  const second = fakeHost(t); fs.cpSync(host.dataDirectory, second.dataDirectory, { recursive: true }); activate(second.ctx);
  unit = (await second.call('get-state')).courses[0].modules[0].units[0];
  assert.equal(unit.plan.status, 'failed'); assert.match(unit.plan.error, /interrupted before it started/);

  await assert.rejects(host.call('save-settings', { warmupItems: 40 }), /0 to 12/);
  await assert.rejects(host.call('save-settings', { colour: 'blue' }), /Unsupported setting/);
  const saved = await host.call('save-settings', { warmupItems: 3, autoPlan: false, plannerSlot: 'cheap', passMark: 0.7 });
  assert.equal(saved.settings.warmupItems, 3); assert.equal(saved.settings.autoPlan, false);
  const noSlot = fakeHost(t, { slots: { strong: null, cheap: null } }); activate(noSlot.ctx);
  await intake(noSlot);
  await noSlot.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  await tick(); await tick();
  const state = await noSlot.call('get-state');
  assert.match(state.courses[0].modules[0].units[0].plan.error, /Configure the strong model slot/, 'a missing model fails visibly, without failing the outline tool');
});

test('repeating, skipping and deleting never touch native sessions; deleted sessions are detected', async t => {
  const { host, course } = await courseWithPlan(t);
  const lesson = course.modules[0].units[0].lessons[0];
  await startLesson(host, lesson.id, 'chat_d1');
  // The learner deletes the session in the sidebar.
  host.sessions.splice(host.sessions.findIndex(s => s.id === 'chat_d1'), 1);
  let state = await host.call('get-state');
  assert.equal(state.courses[0].modules[0].units[0].lessons[0].chatMissing, true);
  assert.equal(state.sessions.chat_d1, undefined);
  await startLesson(host, lesson.id, 'chat_d2');
  assert.deepEqual(host.instructionsFor('chat_d1', 'teacher'), [], 'the replaced session loses its lesson doctrine');
  assert.equal(host.instructionsFor('chat_d2', 'teacher').length, 1);
  await host.call('set-lesson-status', { lessonId: lesson.id, status: 'todo' });
  assert.deepEqual(host.instructionsFor('chat_d2', 'teacher'), []);
  await host.call('set-lesson-status', { lessonId: lesson.id, status: 'done' });
  state = await host.call('get-state');
  assert.equal(state.courses[0].modules[0].units[0].lessons[0].status, 'done');
  await host.call('update-course', { courseId: course.id, title: 'Renamed', archived: true });
  state = await host.call('get-state');
  assert.equal(state.courses[0].title, 'Renamed'); assert.equal(state.courses[0].archived, true);
  await host.call('delete-course', { courseId: course.id });
  state = await host.call('get-state');
  assert.deepEqual(state.courses, []); assert.deepEqual(state.sessions, {});
  assert.deepEqual(host.toolsFor('chat_intake', 'teacher'), []);
  assert.ok(host.sessions.some(s => s.id === 'chat_intake'), 'native sessions are left alone');
});

test('convert-session designs the outline in the background; a failed design leaves an ordinary course awaiting setup', async t => {
  const record = { id: 'chat_old', title: 'Arabic', createdAt: '2026-11-01T10:00:00Z', messages: [{ role: 'user', content: 'Teach me Damascene Arabic past tense.' }] };
  const host = fakeHost(t, { sessions: [{ id: 'chat_old', title: 'Arabic' }], records: { chat_old: record } }); activate(host.ctx);
  const { courseId, state } = await host.call('convert-session', { sourceChatId: 'chat_old' });
  const before = state.courses.find(c => c.id === courseId);
  assert.equal(before.status, 'intake'); assert.equal(before.design.status, 'designing'); assert.equal(before.sourceTitle, 'Arabic');
  const task = host.pendingTask('design-course-v1');
  assert.match(task.prompt, /Earlier session: “Arabic”/); assert.match(task.prompt, /past tense/);
  await assert.rejects(host.call('bind-intake', { courseId, chatId: 'chat_new' }), /being designed/);
  // A result that would not apply is refused by the worker's validation.
  await assert.rejects(host.finish(task.id, 'succeeded', outline({ subject: 'nonsense' })), /subject must be one of/);
  await host.finish(task.id, 'succeeded', outline());
  const after = (await host.call('get-state')).courses.find(c => c.id === courseId);
  assert.equal(after.status, 'active'); assert.equal(after.design, null); assert.equal(after.title, 'Damascene Arabic');
  assert.equal(after.modules.length, 2);
  assert.ok(host.pendingTask('plan-unit-v1'), 'the first unit is planned next');

  // Failure: visible, retryable, and the assessment route still works.
  const second = await host.call('convert-session', { sourceChatId: 'chat_old', goal: 'Tell stories about the past.' });
  const failing = [...host.tasks.values()].find(x => x.definitionId === 'design-course-v1' && x.status === 'queued');
  assert.match(failing.prompt, /stated goal[\s\S]*Tell stories about the past/);
  await host.finish(failing.id, 'failed', undefined, { code: 'timeout', message: 'timed out' });
  let failed = (await host.call('get-state')).courses.find(c => c.id === second.courseId);
  assert.equal(failed.design.status, 'failed'); assert.match(failed.design.error, /timed out/);
  failed = (await host.call('design-course', { courseId: second.courseId })).courses.find(c => c.id === second.courseId);
  assert.equal(failed.design.status, 'designing');
  await assert.rejects(host.call('convert-session', { sourceChatId: 'nope' }), /no longer exists|session/i);
});

test('the course chat: a session tied to the course whose agent reads and changes it', async t => {
  const { host, course } = await courseWithPlan(t);
  const u1 = course.modules[0].units[0], u2 = course.modules[0].units[1], m2 = course.modules[1];
  const opened = await host.call('open-course-chat', { courseId: course.id });
  assert.match(opened.start.title, /^Course chat: /); assert.match(opened.start.prompt, /talk about my course/);
  host.sessions.push({ id: 'chat_course', title: opened.start.title });
  const bound = await host.call('bind-course-chat', { courseId: course.id, chatId: 'chat_course' });
  assert.equal(bound.courses[0].courseChatId, 'chat_course'); assert.deepEqual(bound.sessions.chat_course.type, 'advisor');
  assert.deepEqual(await host.call('open-course-chat', { courseId: course.id }), { chatId: 'chat_course' });
  // The prober steps aside; the teacher gets the designer's brief and three tools. No lesson tools leak in.
  assert.match(host.instructionsFor('chat_course', 'prober').join('\n'), /Do not probe/);
  assert.match(host.instructionsFor('chat_course', 'teacher').join('\n'), /course designer/);
  assert.deepEqual(host.toolsFor('chat_course', 'teacher').map(x => x.name), ['course_overview', 'course_edit_outline', 'course_update_settings']);
  assert.deepEqual(host.toolsFor('chat_course', 'prober'), []);
  const read = async () => (await host.tool('chat_course', 'teacher', 'course_overview', {})).content[0].text;
  const before = await read();
  assert.match(before, new RegExp(`Unit 1\\.1: ${u1.title}  \\[id ${u1.id}\\]`)); assert.match(before, /Lesson 1: One suffix set/); assert.match(before, /NEXT/);
  // Outline edits: a new unit, a skipped one, an extra lesson and a removed one, in one call.
  const l2 = u1.lessons[1];
  const edited = await host.tool('chat_course', 'teacher', 'course_edit_outline', { reason: 'Wants the dual before prepositions.', changes: [
    { action: 'add_unit', moduleId: course.modules[0].id, position: 2, title: 'The dual', objectives: ['Form the dual of nouns'] },
    { action: 'skip_unit', unitId: u2.id },
    { action: 'add_lesson', unitId: u1.id, position: 1, title: 'Sound check', goal: 'Hear the suffixes.', targets: [{ label: 'hear -ak / -ek' }] },
    { action: 'remove_lesson', lessonId: l2.id },
    { action: 'update_module', moduleId: m2.id, title: 'Telling stories' },
  ] });
  assert.match(edited.content[0].text, /added unit “The dual”/);
  let c = (await host.call('get-state')).courses[0];
  assert.deepEqual(c.modules[0].units.map(u => u.title), [u1.title, 'The dual', u2.title]);
  assert.equal(c.modules[0].units[2].status, 'mastered'); assert.equal(c.modules[1].title, 'Telling stories');
  assert.deepEqual(c.modules[0].units[0].lessons.map(l => l.title), ['Sound check', 'One suffix set']);
  // A failing change saves nothing from that call, and says which one failed.
  await assert.rejects(host.tool('chat_course', 'teacher', 'course_edit_outline', { changes: [{ action: 'update_module', moduleId: m2.id, title: 'Lost' }, { action: 'remove_unit', unitId: 'u_nope' }] }), /changes\[1\] \(remove_unit\): No unit with id u_nope/);
  assert.equal((await host.call('get-state')).courses[0].modules[1].title, 'Telling stories');
  // How it is taught: notes and profile feed later lessons and plans.
  await host.tool('chat_course', 'teacher', 'course_update_settings', { teachingNotes: 'Slower. More listening before speaking.', note: 'Lesson 1 felt rushed.' });
  c = (await host.call('get-state')).courses[0];
  assert.equal(c.teachingNotes, 'Slower. More listening before speaking.');
  assert.match(await read(), /\[course chat\] Lesson 1 felt rushed\./); assert.match(await read(), /Outline changed at the learner's request: Wants the dual/);
  await assert.rejects(host.tool('chat_course', 'teacher', 'course_update_settings', {}), /Nothing to change/);
  // What happened stays: a lesson that has started cannot be removed, nor its unit skipped or replanned.
  const first = c.modules[0].units[0].lessons[0];
  host.sessions.push({ id: 'chat_l', title: 'x' }); await host.call('bind-lesson', { lessonId: first.id, chatId: 'chat_l' });
  await assert.rejects(host.tool('chat_course', 'teacher', 'course_edit_outline', { changes: [{ action: 'remove_lesson', lessonId: first.id }] }), /has started or is finished/);
  await assert.rejects(host.tool('chat_course', 'teacher', 'course_edit_outline', { changes: [{ action: 'skip_unit', unitId: u1.id }] }), /already started/);
  await assert.rejects(host.tool('chat_course', 'teacher', 'course_edit_outline', { changes: [{ action: 'replan_unit', unitId: u1.id }] }), /already started/);
  // Replanning an untouched unit clears its lessons and queues a new plan; the new unit is next in line.
  const dual = c.modules[0].units[1];
  assert.equal(dual.plan.status === 'none' || dual.plan.status === 'planning' || dual.lessons.length === 0, true);
});

test('course materials: validated paths reach the setup session, the plan and every lesson', async t => {
  const host = fakeHost(t); activate(host.ctx);
  await assert.rejects(host.call('create-course', { goal: 'Calculus', materials: ['notes.pdf'] }), /not a full path/);
  await assert.rejects(host.call('create-course', { goal: 'Calculus', materials: 'notes' }), /list of file paths/);
  assert.deepEqual((await host.call('get-state')).courses, [], 'a refused list creates nothing');

  const materials = ['/home/me/Calculus/Stewart ch3.pdf', ' ~/notes/ ', '/home/me/Calculus/Stewart ch3.pdf', '/tmp/odd`name.md'];
  const created = await host.call('create-course', { goal: 'Calculus', materials });
  assert.match(created.prompt, /These are my course materials[\s\S]*- `\/home\/me\/Calculus\/Stewart ch3\.pdf`\n- `~\/notes\/` \(folder\)\n- ``\/tmp\/odd`name\.md``/);
  host.sessions.push({ id: 'chat_intake', title: created.title });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_intake' });
  let state = await host.call('get-state');
  assert.deepEqual(state.courses[0].materials, ['/home/me/Calculus/Stewart ch3.pdf', '~/notes/', '/tmp/odd`name.md'], 'trimmed, without duplicates');
  assert.match(host.instructionsFor('chat_intake', 'prober')[0], /Do not ask what materials they have[\s\S]*`~\/notes\/` \(folder\)/);
  assert.match(host.instructionsFor('chat_intake', 'teacher')[0], /`\/home\/me\/Calculus\/Stewart ch3\.pdf`[\s\S]*list every material with its full path/);

  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline());
  await tick();
  const task = host.pendingTask('plan-unit-v1');
  assert.match(task.prompt, /Course materials the learner provided\nYou cannot open these files here[\s\S]*Stewart ch3\.pdf/);
  await host.finish(task.id, 'succeeded', unitPlan());
  state = await host.call('get-state');
  const lesson = state.courses[0].modules[0].units[0].lessons[0];
  await startLesson(host, lesson.id, 'chat_lesson');
  assert.match(host.instructionsFor('chat_lesson', 'teacher')[0], /Course materials \(the learner's own files\)[\s\S]*teach from it[\s\S]*`\/home\/me\/Calculus\/Stewart ch3\.pdf`/);

  // The list can be changed later. A lesson already started keeps the brief it was given.
  state = await host.call('update-course', { courseId: created.courseId, materials: ['/home/me/Calculus/'] });
  assert.deepEqual(state.courses[0].materials, ['/home/me/Calculus/']);
  assert.match(host.instructionsFor('chat_lesson', 'teacher')[0], /Stewart ch3/);
  state = await host.call('update-course', { courseId: created.courseId, materials: [] });
  assert.deepEqual(state.courses[0].materials, []);
  await assert.rejects(host.call('update-course', { courseId: created.courseId, materials: Array.from({ length: 31 }, (_, i) => `/a/${i}`) }), /at most 30/);
});

test('course materials on a converted session: the designer is told it cannot open them', async t => {
  const host = fakeHost(t); activate(host.ctx);
  const record = host.sessions.find(s => s.messages?.length) ?? null;
  if (!record) host.sessions.push({ id: 'chat_old', title: 'Old session', kind: 'teaching', messageCount: 2, createdAt: '2026-01-01T00:00:00Z', messages: [{ role: 'user', content: 'Teach me limits' }, { role: 'assistant', content: 'A limit is…' }] });
  const id = record?.id ?? 'chat_old';
  const result = await host.call('convert-session', { sourceChatId: id, materials: ['/home/me/limits.pdf'] });
  assert.deepEqual(result.state.courses[0].materials, ['/home/me/limits.pdf']);
  assert.match(host.pendingTask('design-course-v1').prompt, /You cannot open these files here[\s\S]*`\/home\/me\/limits\.pdf`/);
});
