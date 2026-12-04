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
const { wordsInRecord, fenceWords } = require('../src/words.cjs');

const fence = (body, meta = 'lang=ar-SY') => '```sentence ' + meta + '\n' + body + '\n```';
const HOW = fence('target: [كيف]1 [حضرتك]2؟\nreading: [keef]1 [ḥaḍərtak]2?\nmeaning: [How]1 are [you (formal, to a man)]2?');
const HOUSE = fence('target: [بيتي]1 [كبير]2.\nreading: [bēti]1 [kbīr]2.\nmeaning: [My house]1 is [big]2.');
const BUILD = fence('target: [كيف]1 [بيتي]2؟\nmeaning: [How]1 is [my house]2?', 'lang=ar-SY build');
const lessonRecord = (id, texts) => ({ id, title: 'Lesson', messages: [
  { role: 'user', content: 'Start my next course lesson.' },
  { role: 'assistant', content: [{ type: 'text', text: `First sentence:\n\n${texts[0]}\n\nNow a check.` }, { type: 'toolCall', id: 'c1', name: 'explain', arguments: { markdown: texts.slice(1).join('\n\n') } }] },
] });
const clock = (t, start = Date.UTC(2026, 11, 3, 12)) => {
  const real = Date.now; let now = start;
  Date.now = () => now; t.after(() => { Date.now = real; });
  return { advance(ms) { now += ms; } };
};

test('sentence fences give one word per numbered block, with the sentence as its example', () => {
  const words = fenceWords('lang=ar-SY', 'target: [كيف]1 [حضرتك]2؟\nreading: [keef]1 [ḥaḍərtak]2?\nmeaning: [How]1 are [you]2?\nliteral: How your-presence?');
  assert.deepEqual(words.map(w => [w.term, w.reading, w.meaning]), [['كيف', 'keef', 'How'], ['حضرتك', 'ḥaḍərtak', 'you']]);
  assert.equal(words[0].example, 'كيف حضرتك؟'); assert.equal(words[0].exampleMeaning, 'How are you?'); assert.equal(words[0].language, 'ar-SY');
  assert.deepEqual(fenceWords('', 'target: [شكراً]1!\nmeaning: [Thank you]1!').map(w => [w.term, w.example]), [['شكراً', undefined]], 'a one-block sentence is its own example');
  assert.deepEqual(fenceWords('', 'target: [؟]1 [كيف]2\nmeaning: [?]1 how'), [], 'punctuation and blocks without a meaning are left out');
  assert.deepEqual(fenceWords('', 'meaning: [How]1'), []);
  const record = lessonRecord('x', [HOW, HOUSE, BUILD]);
  assert.deepEqual(wordsInRecord(record).map(w => w.term), ['كيف', 'حضرتك', 'بيتي', 'كبير'], 'prose and tool arguments are both read; repeats are dropped');
});

test('a lesson collects its words, the teacher\'s own item wins, and practice gives spaced-review feedback', async t => {
  const time = clock(t);
  const { host, course } = await courseWithPlan(t);
  const unit = course.modules[0].units[0], lesson = unit.lessons[0];
  await startLesson(host, lesson.id, 'chat_w1');
  host.records.chat_w1 = lessonRecord('chat_w1', [HOW]);
  // Mid-lesson: the Words button shows what the lesson has taught so far.
  let book = await host.call('words', { chatId: 'chat_w1' });
  assert.deepEqual(book.words.map(w => [w.term, w.stage, w.source, w.sentence]), [['كيف', 'new', 'lesson', false], ['حضرتك', 'new', 'lesson', false], ['كيف حضرتك؟', 'new', 'lesson', true]], 'the words, then the whole sentence');
  assert.deepEqual(book.summary.stages, { new: 3, learning: 0, familiar: 0, known: 0 }); assert.equal(book.summary.fresh, 3);
  assert.equal((await host.call('words', { chatId: 'chat_w1' })).words.length, 3, 'reading the same transcript again adds nothing');
  await assert.rejects(host.call('words', { chatId: 'chat_other' }), /not a course lesson/);
  // One of them is practised before the lesson ends.
  const how = book.words[0];
  let state = await host.call('rate-card', { itemId: how.id, mode: 'recognition', rating: 3, requestId: 'w1', lessonId: lesson.id });
  assert.deepEqual([state.rated.before, state.rated.after, state.rated.itemId], ['new', 'learning', how.id]);
  assert.ok(state.rated.due > Date.now(), 'the learner is told when it comes back');
  // The lesson goes on, then completes; the teacher lists كيف itself with a fuller entry.
  host.records.chat_w1 = lessonRecord('chat_w1', [HOW, HOUSE, BUILD]);
  const done = await host.tool('chat_w1', 'teacher', 'course_lesson_complete', {
    summary: 'Greets formally.', targets: lesson.targets.map((_, i) => ({ target: `T${i + 1}`, outcome: 'secure' })),
    items: [{ kind: 'vocab', prompt: 'how', answer: 'كيف', fields: { term: 'كيف', meaning: 'how', reading: 'kīf', note: 'also شلون' }, target: 'T1' }],
  });
  assert.match(done.content[0].text, /3 words from this lesson's sentence blocks are in the learner's review list/);
  assert.match(done.content[0].text, /```words fence/);
  book = await host.call('words', { lessonId: lesson.id });
  assert.deepEqual(book.words.filter(w => !w.sentence).map(w => w.term).sort(), ['بيتي', 'حضرتك', 'كبير', 'كيف'].sort());
  assert.deepEqual(book.words.filter(w => w.sentence).map(w => w.term), ['كيف حضرتك؟', 'بيتي كبير.', 'كيف بيتي؟'], 'model sentences and build prompts are reviewed as sentences');
  const kept = book.words.find(w => w.term === 'كيف');
  assert.equal(kept.source, null, 'the teacher\'s item replaced the collected one'); assert.equal(kept.reading, 'kīf');
  assert.equal(kept.stage, 'familiar', 'being taught and checked counts as its first review');
  let view = await host.call('get-state');
  assert.equal(view.courses[0].modules[0].units[0].lessons[0].words, 7);
  assert.deepEqual(view.courses[0].review.stages, { new: 6, learning: 0, familiar: 1, known: 0 });
  // Taught words are not held back by the daily limit on new items.
  await host.call('save-settings', { newPerDay: 0 });
  state = await host.call('next-card', { lessonId: lesson.id });
  assert.equal(state.counts.new, 6); assert.equal(state.card.isNew, true);
  // Forget one twice, learn the others: the schedule and the next lesson both hear about it.
  const hard = book.words.find(w => w.term === 'كبير');
  await host.call('rate-card', { itemId: hard.id, mode: 'recognition', rating: 1, requestId: 'w2', lessonId: lesson.id });
  for (const [i, w] of book.words.filter(x => x.stage === 'new' && x.id !== hard.id).entries()) await host.call('rate-card', { itemId: w.id, mode: 'production', rating: 4, requestId: `w3${i}`, lessonId: lesson.id });
  book = await host.call('words', { courseId: course.id });
  assert.equal(book.summary.reviewedToday, 7); assert.equal(book.summary.forgottenToday, 1);
  assert.equal(book.words.find(w => w.id === hard.id).stage, 'learning');
  assert.equal(book.summary.forecast.length, 7); assert.equal(book.summary.forecast.reduce((n, f) => n + f.count, 0) <= 7, true);
  assert.ok(book.lessons[lesson.id].title);
  const cards = await host.call('practice-cards', { lessonId: lesson.id });
  assert.equal(cards.cards.length, 7, 'going through all once covers the whole lesson');
  time.advance(60 * 60000);
  await host.call('save-settings', { warmupItems: 0 }); // otherwise the warm-up asks it directly
  await startLesson(host, unit.lessons[1].id, 'chat_w2');
  const brief = host.instructionsFor('chat_w2', 'teacher')[0];
  assert.match(brief, /Words that are not sticking yet[\s\S]*كبير \(kbīr\) — big/);
  assert.match(brief, /every numbered block that has a target and a meaning becomes a word/);
});

test('a form label makes a shared meaning answerable', () => {
  const { fenceWords } = require('../src/words.cjs');
  const trainer = require('../src/trainer.cjs');
  const scheduler = require('../src/scheduler.cjs');
  const words = fenceWords('lang=ar-SY', 'target: [طبختي]1 [اليوم]2؟\nreading: [ṭabaxti]1 [il-yōm]2?\nmeaning: [did you cook]1 [today]2?\nforms: 1 = you, fem. sing.');
  assert.equal(words[0].form, 'you, fem. sing.');
  assert.equal(words[1].form, undefined);
  const item = (id, fields) => ({ id, courseId: 'c', kind: 'vocab', prompt: fields.meaning, answer: fields.term, fields, schedule: scheduler.createSchedule(0), createdAt: 0 });
  const state = { settings: { tts: {} }, items: {
    a: item('a', { term: 'طبختي', reading: 'ṭabaxti', meaning: 'did you cook', form: 'you, fem. sing.' }),
    b: item('b', { term: 'طبخت', reading: 'ṭabaxt', meaning: 'did you cook', form: 'you, masc. sing.' }),
    c: item('c', { term: 'إنتَ', reading: 'inta', meaning: 'you' }), d: item('d', { term: 'إنتِ', reading: 'inti', meaning: 'you' }),
    e: item('e', { term: 'كتابك', meaning: 'your book (to a man)' }),
  } };
  const produce = (id) => { let card; do card = trainer.buildCard(state, state.items[id], 0, Math.random); while (card.mode !== 'production'); return card; };
  const a = produce('a');
  assert.equal(a.front.text, 'did you cook');
  assert.equal(a.front.form, 'you, fem. sing.');
  assert.equal(a.front.not, undefined, 'the form already tells the two apart');
  assert.deepEqual(a.typed.rivals.map(r => r.form), ['you, masc. sing.']);
  assert.match(a.back.text, /you, fem\. sing\./);
  // Without a form, the card at least names the word that is not meant.
  assert.deepEqual(produce('c').front.not.map(n => n.term), ['إنتِ']);
  assert.equal(trainer.ambiguous(state, state.items.c), true);
  assert.equal(trainer.ambiguous(state, state.items.a), false);
  assert.deepEqual(trainer.formOf(state.items.e), { meaning: 'your book', form: 'to a man', own: false });
});

test('a sentence card is drawn from its blocks and carries who is addressed', () => {
  const { fenceSentence } = require('../src/words.cjs');
  const trainer = require('../src/trainer.cjs');
  const scheduler = require('../src/scheduler.cjs');
  const entry = fenceSentence('lang=ar-SY', 'target: [بيتكن]1 [مريح]2.\nreading: [bētkon]1 [mrīḥ]2.\nmeaning: [Your house]1 is [comfortable]2.\ntags: speaking to a group');
  assert.deepEqual(entry.fields, { term: 'بيتكن مريح.', meaning: 'Your house is comfortable.', reading: 'bētkon mrīḥ.', form: 'speaking to a group', language: 'ar-SY' });
  assert.equal(fenceSentence('', 'target: [شكراً]1!\nmeaning: [Thank you]1!'), null, 'a one-block sentence is already a word');
  const item = { id: 's', courseId: 'c', kind: 'vocab', prompt: entry.fields.meaning, answer: entry.fields.term, fields: entry.fields, sentence: entry.sentence, schedule: scheduler.createSchedule(0), createdAt: 0 };
  let card; do card = trainer.buildCard({ settings: { tts: {} }, items: { s: item } }, item, 0, Math.random); while (card.mode !== 'production');
  assert.equal(card.front.form, 'speaking to a group');
  assert.match(card.sentence.source, /^target: \[بيتكن\]1 \[مريح\]2\./);
  assert.match(card.sentence.source, /tags: speaking to a group/);
  assert.equal(card.sentence.meta, 'lang=ar-SY');
});

test('a course\'s sessions share one knowledge-graph region named after the course', async t => {
  const { host, course } = await courseWithPlan(t);
  const calls = [];
  host.ctx.learning.setSessionRegion = (id, region) => { calls.push([id, region]); const s = host.sessions.find(x => x.id === id); if (s) { if (region) s.region = region; else delete s.region; } };
  await startLesson(host, course.modules[0].units[0].lessons[0].id, 'chat_r1');
  await new Promise(resolve => setTimeout(resolve, 600));
  const region = { id: `course:${course.id}`, label: course.title };
  assert.deepEqual(calls.filter(c => c[0] === 'chat_r1'), [['chat_r1', region]]);
  assert.deepEqual(calls.find(c => c[0] === 'chat_intake')?.[1], region, 'the setup session belongs to the course too');
  const before = calls.length;
  await host.call('save-settings', { newPerDay: 5 });
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(calls.length, before, 'nothing is rewritten when the regions already match');
});
