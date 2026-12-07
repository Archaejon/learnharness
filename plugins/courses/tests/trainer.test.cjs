'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { activate } = require('../src/backend.cjs');
const trainer = require('../src/trainer.cjs');
const speech = require('../src/tts.cjs');
const { fakeHost } = require('./helpers.cjs');

async function list(t, options) {
  const host = fakeHost(t, options); activate(host.ctx);
  const state = await host.call('create-list', { title: 'Damascene words', language: 'ar-SY' });
  return { host, course: state.courses[0] };
}
const clock = (t, start = Date.UTC(2026, 11, 2, 12)) => {
  const real = Date.now; let now = start;
  Date.now = () => now; t.after(() => { Date.now = real; });
  return { advance(ms) { now += ms; }, get now() { return now; } };
};

test('a vocabulary list: import, duplicates, manual items and editing without losing the schedule', async t => {
  const { host, course } = await list(t);
  assert.equal(course.status, 'list'); assert.deepEqual(course.next, { type: 'list' }); assert.equal(course.language, 'ar-SY');
  await assert.rejects(host.call('create-list', { title: 'x', language: 'arabic!' }), /language tag/);
  const text = 'بيت\thouse\tbēt\tبيتي كبير\tmy house is big\n# a comment\n\nشو | what | šū\nسيارة;car\nbroken line';
  const first = await host.call('import-items', { courseId: course.id, text });
  assert.deepEqual({ added: first.added, skipped: first.skipped }, { added: 3, skipped: 0 });
  assert.match(first.problems[0], /Line 6: needs a term and a meaning/);
  const again = await host.call('import-items', { courseId: course.id, text: 'بَيْت\thome\nكتاب\tbook' });
  assert.deepEqual({ added: again.added, skipped: again.skipped }, { added: 1, skipped: 1 }, 'the same word with pointing is a duplicate');
  await assert.rejects(host.call('import-items', { courseId: course.id, text: '   ' }), /Paste at least one line/);
  let items = await host.call('list-items', { courseId: course.id });
  const house = items.find(i => i.fields.term === 'بيت');
  assert.deepEqual(house.fields, { term: 'بيت', meaning: 'house', reading: 'bēt', example: 'بيتي كبير', exampleMeaning: 'my house is big', language: 'ar-SY' });
  assert.equal(house.schedule.state, 0); assert.equal(house.unitId, null);
  await host.call('add-item', { courseId: course.id, item: { kind: 'fact', prompt: 'Who wrote the grammar?', answer: 'Cowell' } });
  await assert.rejects(host.call('add-item', { courseId: course.id, item: { kind: 'fact', prompt: ' ', answer: 'x' } }), /prompt must not be blank/);
  // Review it once, then edit the text: the schedule and history stay.
  await host.call('rate-card', { itemId: house.id, mode: 'recognition', rating: 3, requestId: 'r1' });
  await host.call('update-item', { itemId: house.id, item: { kind: 'vocab', prompt: 'house, home', answer: 'بيت', fields: { term: 'بيت', meaning: 'house, home', reading: 'bēt' } } });
  items = await host.call('list-items', { courseId: course.id });
  const edited = items.find(i => i.id === house.id);
  assert.equal(edited.fields.meaning, 'house, home'); assert.equal(edited.fields.language, 'ar-SY', 'the list language is filled in again');
  assert.equal(edited.schedule.reps, 1); assert.deepEqual(edited.modes, { recognition: 3 });
  await host.call('update-item', { itemId: house.id, suspended: true });
  assert.equal((await host.call('list-items', { courseId: course.id })).find(i => i.id === house.id).due, false);
  await host.call('delete-items', { itemIds: [house.id] });
  assert.equal((await host.call('list-items', { courseId: course.id })).length, 4);
  await assert.rejects(host.call('update-item', { itemId: house.id, suspended: false }), /no longer exists/);
});

test('review order: ready learning steps, due reviews, new items within the daily allowance, then steps coming up', async t => {
  const time = clock(t);
  const { host, course } = await list(t);
  await host.call('save-settings', { newPerDay: 2 });
  await host.call('import-items', { courseId: course.id, text: 'واحد\tone\nاثنين\ttwo\nتلاتة\tthree' });
  let state = await host.call('next-card', { courseId: course.id });
  assert.deepEqual(state.counts, { learning: 0, review: 0, new: 2 }, 'only the daily allowance of new items is offered');
  assert.equal(state.card.isNew, true); assert.ok(['recognition', 'production'].includes(state.card.mode));
  assert.deepEqual(Object.keys(state.card.intervals), ['1', '2', '3', '4']);
  const firstId = state.card.itemId;
  // Again → a learning step one minute away; the other new item comes next, not the same card.
  state = await host.call('rate-card', { itemId: firstId, mode: state.card.mode, rating: 1, requestId: 'a', courseId: course.id });
  assert.notEqual(state.card.itemId, firstId); assert.equal(state.counts.new, 1); assert.equal(state.counts.learning, 1);
  const secondId = state.card.itemId;
  // A retried request is not applied twice.
  const before = (await host.call('list-items', { courseId: course.id })).find(i => i.id === firstId).schedule.reps;
  await host.call('rate-card', { itemId: firstId, mode: 'recognition', rating: 1, requestId: 'a', courseId: course.id });
  assert.equal((await host.call('list-items', { courseId: course.id })).find(i => i.id === firstId).schedule.reps, before);
  // Easy on a new item graduates it straight to review.
  state = await host.call('rate-card', { itemId: secondId, mode: state.card.mode, rating: 4, requestId: 'b', courseId: course.id });
  assert.equal(state.card.itemId, firstId, 'with nothing else left, the pending learning step is shown early');
  assert.deepEqual(state.counts, { learning: 1, review: 0, new: 0 }, 'the allowance of two new items is used up for today');
  state = await host.call('rate-card', { itemId: firstId, mode: state.card.mode, rating: 3, requestId: 'c', courseId: course.id });
  assert.equal(state.card, null); assert.equal(state.total, 0);
  assert.equal(state.statistics.states.review, 2); assert.equal(state.statistics.states.new, 1);
  assert.equal(state.statistics.activity.at(-1).count, 3);
  // Next study day: the third word is introduced and due reviews come first.
  time.advance(3 * 86400000);
  state = await host.call('next-card', { courseId: course.id });
  assert.equal(state.counts.new, 1); assert.ok(state.counts.review >= 1);
  assert.equal(state.card.isNew, false, 'due reviews come before new items');
  const whole = await host.call('next-card', {});
  assert.deepEqual(whole.counts, state.counts, 'reviewing everything includes the list');
  const view = await host.call('get-state');
  assert.equal(view.review.due, state.counts.review); assert.equal(view.courses[0].review.fresh, 1);
  await assert.rejects(host.call('rate-card', { itemId: state.card.itemId, mode: 'recall', rating: 7, requestId: 'e' }), /Again, Hard, Good or Easy/);
});

test('vocabulary cards: recognition, production with typed answers, and listening only when a voice exists', () => {
  const item = { id: 'i', courseId: 'c', kind: 'vocab', prompt: 'house', answer: 'بيت', fields: { term: 'بيت', reading: 'bēt', meaning: 'house', literal: 'dwelling', example: 'بيتي كبير', exampleMeaning: 'my house is big', language: 'ar-SY' }, schedule: require('../src/scheduler.cjs').createSchedule(0), modes: {} };
  const settings = tts => ({ retention: 0.9, learningSteps: [1, 10], relearningSteps: [10], dayStart: 4, tts });
  const off = { settings: settings({ provider: 'off', voices: {} }) };
  assert.deepEqual(trainer.modesFor(item, off.settings.tts), ['recognition', 'production']);
  const azure = { settings: settings({ provider: 'azure', voices: {} }) };
  assert.deepEqual(trainer.modesFor(item, azure.settings.tts), ['recognition', 'production', 'listening']);
  assert.deepEqual(trainer.modesFor({ ...item, fields: { ...item.fields, language: 'jdt' } }, azure.settings.tts), ['recognition', 'production'], 'no Azure voice for Juhuri');
  assert.deepEqual(trainer.modesFor({ ...item, fields: { ...item.fields, language: 'jdt' } }, { provider: 'azure', voices: { jdt: 'az-AZ-BanuNeural' } }), ['recognition', 'production', 'listening'], 'unless the learner assigns one');
  assert.deepEqual(trainer.modesFor({ kind: 'concept', prompt: 'q', answer: 'a' }, azure.settings.tts), ['recall']);
  const pick = mode => trainer.buildCard(azure, { ...item, modes: Object.fromEntries(['recognition', 'production', 'listening'].filter(m => m !== mode).map(m => [m, 4])) }, 0, () => 0.99 * (mode === 'recognition' ? 0.2 : mode === 'production' ? 0.6 : 1));
  const recognition = pick('recognition');
  assert.equal(recognition.mode, 'recognition'); assert.equal(recognition.front.text, 'بيت'); assert.equal(recognition.front.large, true);
  assert.match(recognition.back.text, /\*\*بيت\*\*  ·  \*bēt\*\n\nhouse\n\nLiterally: dwelling\n\n> بيتي كبير\n> my house is big/);
  assert.deepEqual(recognition.back.audio, { text: 'بيت', language: 'ar-SY' });
  const production = pick('production');
  assert.equal(production.front.text, 'house'); assert.deepEqual(production.typed.accept, ['بيت', 'bēt']);
  const listening = pick('listening');
  assert.equal(listening.front.text, undefined); assert.deepEqual(listening.front.audio, { text: 'بيت', language: 'ar-SY' });
  // Weak routes are favoured, never exclusive.
  const weak = { ...item, modes: { recognition: 4, production: 1 } };
  const counts = { recognition: 0, production: 0 };
  for (let i = 0; i < 100; i++) counts[trainer.chooseMode(weak, ['recognition', 'production'], () => i / 100)]++;
  assert.deepEqual(counts, { recognition: 20, production: 80 });
  assert.equal(trainer.voiceFor({ provider: 'azure', voices: {} }, 'ar-SY'), 'ar-SY-AmanyNeural');
  assert.equal(trainer.voiceFor({ provider: 'azure', voices: { ar: 'ar-SY-LaithNeural' } }, 'ar-SY'), 'ar-SY-LaithNeural');
  assert.equal(trainer.voiceFor({ provider: 'azure', voices: {} }, 'fa'), 'fa-IR-DilaraNeural');
  assert.equal(trainer.voiceFor({ provider: 'azure', voices: {} }, 'jdt'), null);
});

test('speech: provider requests, on-disk cache, key storage and errors', async t => {
  const requests = [];
  let status = 200;
  const fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init.headers, body: init.body, method: init.method ?? 'GET' });
    if (status !== 200) return new Response('denied', { status });
    if (String(url).endsWith('/voices/list')) return Response.json([{ ShortName: 'ar-SY-AmanyNeural', Locale: 'ar-SY', Gender: 'Female', LocalName: 'أماني' }, { bad: true }]);
    return new Response(new Uint8Array(200).fill(7), { status: 200 });
  };
  const host = fakeHost(t); host.ctx.fetch = fetch; activate(host.ctx);
  await assert.rejects(host.call('tts-speak', { text: 'مرحبا', language: 'ar-SY' }), /Speech is turned off/);
  let state = await host.call('save-settings', { tts: { provider: 'azure', azureRegion: 'uksouth', rate: 0.8 } });
  assert.equal(state.settings.tts.provider, 'azure'); assert.equal(state.settings.tts.autoplay, true, 'a partial speech patch keeps the other fields');
  assert.deepEqual(state.speechKeys, { azure: false, openai: false, elevenlabs: false });
  await assert.rejects(host.call('tts-speak', { text: 'مرحبا', language: 'ar-SY' }), /Add your Azure Speech key and region/);
  await assert.rejects(host.call('tts-save-key', { provider: 'azure', key: 'two words' }), /does not look like an API key/);
  state = await host.call('tts-save-key', { provider: 'azure', key: ' secret-key ' });
  assert.equal(state.speechKeys.azure, true);
  const secretsFile = path.join(host.dataDirectory, 'secrets.json');
  assert.equal(fs.statSync(secretsFile).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(path.join(host.dataDirectory, 'courses.json'), 'utf8'), /secret-key/, 'keys never enter the main snapshot');
  assert.doesNotMatch(JSON.stringify(state), /secret-key/, 'or the view sent to the window');

  const first = await host.call('tts-speak', { text: '  مرحبا  <b> ', language: 'ar-SY' });
  assert.equal(first.mime, 'audio/mpeg'); assert.equal(first.cached, false); assert.equal(Buffer.from(first.base64, 'base64').length, 200);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://uksouth.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(requests[0].headers['Ocp-Apim-Subscription-Key'], 'secret-key');
  assert.equal(requests[0].body, '<speak version="1.0" xml:lang="ar-SY"><voice name="ar-SY-AmanyNeural"><prosody rate="-20%">مرحبا &lt;b&gt;</prosody></voice></speak>');
  const second = await host.call('tts-speak', { text: 'مرحبا <b>', language: 'ar-SY' });
  assert.equal(second.cached, true); assert.equal(requests.length, 1, 'the same phrase is not synthesised twice');
  await assert.rejects(host.call('tts-speak', { text: 'x'.repeat(601), language: 'ar-SY' }), /limited to 600 characters/);
  await assert.rejects(host.call('tts-speak', { text: 'sholem', language: 'jdt' }), /No Azure voice is set for “jdt”/);
  assert.deepEqual(await host.call('tts-voices'), [{ name: 'ar-SY-AmanyNeural', locale: 'ar-SY', gender: 'Female', label: 'أماني' }]);
  status = 401;
  await assert.rejects(host.call('tts-speak', { text: 'جديد', language: 'ar-SY' }), /Azure Speech refused the request \(401\)\. Check the key \(and region\)\. denied/);
  status = 200;

  await host.call('tts-save-key', { provider: 'openai', key: 'sk-test' });
  await host.call('save-settings', { tts: { provider: 'openai', rate: 1 } });
  await host.call('tts-speak', { text: 'سلام', language: 'fa-IR' });
  const openai = requests.at(-1), body = JSON.parse(openai.body);
  assert.equal(openai.url, 'https://api.openai.com/v1/audio/speech'); assert.equal(openai.headers.Authorization, 'Bearer sk-test');
  assert.equal(body.model, 'gpt-4o-mini-tts'); assert.equal(body.voice, 'coral'); assert.equal(body.input, 'سلام'); assert.match(body.instructions, /fa-IR/);

  await host.call('tts-save-key', { provider: 'elevenlabs', key: 'el-test' });
  await assert.rejects(host.call('save-settings', { tts: { elevenVoiceId: 'bad id!' } }), /letters and digits only/);
  await host.call('save-settings', { tts: { provider: 'elevenlabs', elevenVoiceId: 'abc123' } });
  await host.call('tts-speak', { text: 'שלום', language: 'he' });
  const eleven = requests.at(-1);
  assert.equal(eleven.url, 'https://api.elevenlabs.io/v1/text-to-speech/abc123?output_format=mp3_44100_128'); assert.equal(eleven.headers['xi-api-key'], 'el-test');
  assert.equal(JSON.parse(eleven.body).model_id, 'eleven_multilingual_v2');

  state = await host.call('tts-save-key', { provider: 'azure', key: '' });
  assert.equal(state.speechKeys.azure, false, 'an empty key removes it');
  await assert.rejects(host.call('save-settings', { tts: { provider: 'siri' } }), /Unknown speech provider/);
  await assert.rejects(host.call('save-settings', { tts: { voices: { 'not a tag': 'x' } } }), /not a language tag/);
  assert.equal(speech.validate({ voices: { 'ar-SY': 'ar-SY-LaithNeural' } }, speech.defaults()).voices['ar-SY'], 'ar-SY-LaithNeural');
  await host.call('tts-clear-cache');
  assert.equal(fs.existsSync(path.join(host.dataDirectory, 'tts-cache')), false);
});

test('lessons mention audio only when the course language can be spoken', async t => {
  const host = fakeHost(t); activate(host.ctx);
  const created = await host.call('create-course', { goal: 'Arabic' });
  host.sessions.push({ id: 'chat_i', title: 'i' });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_i' });
  const { outline, unitPlan } = require('./helpers.cjs');
  await assert.rejects(host.tool('chat_i', 'teacher', 'course_save_outline', outline({ targetLanguage: 'Syrian' })), /targetLanguage must be a language tag/);
  await host.tool('chat_i', 'teacher', 'course_save_outline', outline({ targetLanguage: 'ar-SY' }));
  await new Promise(resolve => setImmediate(resolve));
  await host.finish(host.pendingTask('plan-unit-v1').id, 'succeeded', unitPlan());
  const state = await host.call('get-state');
  assert.equal(state.courses[0].language, 'ar-SY');
  const lesson = state.courses[0].modules[0].units[0].lessons[0];
  host.sessions.push({ id: 'chat_l', title: 'l' });
  await host.call('bind-lesson', { lessonId: lesson.id, chatId: 'chat_l' });
  assert.match(host.instructionsFor('chat_l', 'prober')[0], /Subject kind: language · target language: ar-SY/);
  assert.doesNotMatch(host.instructionsFor('chat_l', 'teacher')[0], /### Audio/);
  await host.call('save-settings', { tts: { provider: 'azure' } });
  assert.match(host.instructionsFor('chat_l', 'teacher')[0], /### Audio[\s\S]*```say lang=ar-SY/);
  // Vocabulary recorded by the lesson inherits the course language.
  await host.tool('chat_l', 'teacher', 'course_lesson_complete', { summary: 's', targets: [{ target: 'T1', outcome: 'secure' }, { target: 'T2', outcome: 'secure' }], items: [{ kind: 'vocab', prompt: 'house', answer: 'بيت', fields: { term: 'بيت', meaning: 'house' } }] });
  const items = await host.call('list-items', { courseId: state.courses[0].id });
  assert.equal(items[0].fields.language, 'ar-SY');
});

test('vocabulary and concepts are reviewed apart', async t => {
  const { host, course } = await list(t);
  await host.call('import-items', { courseId: course.id, text: 'بيت\thouse\nشو\twhat' });
  await host.call('add-item', { courseId: course.id, item: { kind: 'fact', prompt: 'Who wrote the grammar?', answer: 'Cowell' } });
  const state = await host.call('get-state'), review = state.courses[0].review;
  assert.deepEqual([review.total, review.vocab.total, review.vocab.fresh, review.concepts.total, review.concepts.fresh], [3, 2, 2, 1, 1]);
  assert.deepEqual([state.review.vocab.fresh, state.review.concepts.fresh], [2, 1]);
  // A concepts sitting never shows a word, and rating its one card ends it while the words still wait.
  const first = await host.call('next-card', { courseId: course.id, kinds: 'concepts' });
  assert.equal(first.total, 1); assert.equal(first.statistics.total, 1); assert.match(JSON.stringify(first.card), /Who wrote the grammar/);
  const after = await host.call('rate-card', { itemId: first.card.itemId, mode: first.card.mode, rating: 4, requestId: 'r1', courseId: course.id, kinds: 'concepts' });
  assert.equal(after.card, null);
  const words = await host.call('next-card', { kinds: 'vocab' });
  assert.equal(words.total, 2); assert.doesNotMatch(JSON.stringify(words.card), /grammar/);
  // The word list and the concept list are separate pages, each pointing at the other.
  const page = await host.call('words', { courseId: course.id, kinds: 'vocab' });
  assert.equal(page.words.length, 2); assert.deepEqual(page.other, { kinds: 'concepts', total: 1, waiting: 0 });
  assert.equal((await host.call('words', { courseId: course.id, kinds: 'concepts' })).words.length, 1);
  assert.equal((await host.call('practice-cards', { courseId: course.id, kinds: 'concepts' })).cards.length, 1);
});

test('words without a grammar tag are tagged without being asked, and the card then shows the form', async t => {
  const { host, course } = await list(t);
  await host.call('import-items', { courseId: course.id, text: 'חִזְּקוּ\tstrengthened\tḥizzequ\nחִזֵּק\tstrengthened\tḥizzeq' });
  const first = await host.call('next-card', { courseId: course.id, kinds: 'vocab' });
  assert.equal(first.tagging, true);
  await new Promise(resolve => setImmediate(resolve));
  const task = host.pendingTask('tag-words-v1');
  assert.ok(task, 'the tagging job started on its own'); assert.match(task.prompt, /ḥizzequ/);
  assert.equal((await host.call('next-card', { courseId: course.id, kinds: 'vocab' })).tagging, true);
  assert.equal(host.tasks.size, 1, 'one job at a time');
  await host.finish(task.id, 'succeeded', { forms: [{ n: 1, form: 'about a group' }, { n: 2, form: 'about a man' }] });
  const items = await host.call('list-items', { courseId: course.id });
  assert.deepEqual(items.map(i => i.fields.form), ['about a group', 'about a man']);
  const after = await host.call('next-card', { courseId: course.id, kinds: 'vocab' });
  assert.equal(after.tagging, false); assert.equal(host.tasks.size, 1, 'nothing left to tag');
  // A concepts sitting never starts it.
  assert.equal((await host.call('next-card', { courseId: course.id, kinds: 'concepts' })).tagging, false);
});

test('a question about the card on screen is answered by the planning model, with the card as context', async t => {
  const { host, course } = await list(t);
  await host.call('import-items', { courseId: course.id, text: 'חִזְּקוּ\tstrengthened\tḥizzequ\tהַבָּנִים חִזְּקוּ אֶת־מֹשֶׁה\tThe sons strengthened Moshe' });
  const [item] = await host.call('list-items', { courseId: course.id });
  await assert.rejects(host.call('ask-item', { itemId: item.id, question: '  ' }), /Type a question/);
  await assert.rejects(host.call('ask-item', { itemId: 'nope', question: 'why?' }), /no longer exists/);
  host.answers.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'It is the plural: **they** strengthened.' }] });
  const first = await host.call('ask-item', { itemId: item.id, question: 'Why does it end in -u?' });
  assert.equal(first.answer, 'It is the plural: **they** strengthened.');
  const sent = host.completions.at(-1);
  assert.equal(sent.purpose, 'user'); assert.deepEqual(sent.model.id, 'strong');
  assert.match(sent.context.messages[0].content, /Word: חִזְּקוּ/); assert.match(sent.context.messages[0].content, /The sons strengthened Moshe/); assert.match(sent.context.messages[0].content, /Question: Why does it end in -u\?/);
  await host.call('ask-item', { itemId: item.id, question: 'And the singular?', thread: [{ question: 'Why does it end in -u?', answer: first.answer }] });
  assert.match(host.completions.at(-1).context.messages[0].content, /Your earlier answer: It is the plural/);
  host.answers.push({ role: 'assistant', stopReason: 'error', errorMessage: 'quota', content: [] });
  await assert.rejects(host.call('ask-item', { itemId: item.id, question: 'x?' }), /did not answer: quota/);
  // Asking never touches the schedule.
  assert.equal((await host.call('list-items', { courseId: course.id }))[0].schedule.state, 0);
});

test('cloze: a sentence with one word missing, choices from the same course, and a cloze-only sitting', async t => {
  const cloze = require('../src/cloze.cjs');
  const { host, course } = await list(t);
  await host.call('import-items', { courseId: course.id, text: 'بيت\thouse\tbēt\tبيتي كبير\tmy house is big\nشو\twhat\tšū\nسيارة\tcar\tsayyāra\nكتاب\tbook\tktāb' });
  await host.call('add-item', { courseId: course.id, item: { kind: 'fact', prompt: 'Capital of Syria?', answer: 'Damascus' } });
  const listed = await host.call('list-items', { courseId: course.id }), settings = (await host.call('get-state')).settings;
  const state = { settings, courses: [{ id: course.id }], reviews: [], items: Object.fromEntries(listed.map(i => [i.id, { ...i, courseId: course.id }])) };
  const sentence = { id: 'sent-1', courseId: course.id, unitId: null, lessonId: null, kind: 'vocab', prompt: 'How are you?', answer: 'كيف حضرتك؟', createdAt: 5, source: 'lesson',
    fields: { term: 'كيف حضرتك؟', meaning: 'How are you?', reading: 'keef ḥaḍərtak?', language: 'ar-SY' },
    sentence: { target: '[كيف]1 [حضرتك]2؟', reading: '[keef]1 [ḥaḍərtak]2?', meaning: '[How]1 are [you]2?' },
    schedule: { ...Object.values(state.items)[0].schedule } };
  state.items[sentence.id] = sentence;
  // What can be blanked: each block of a sentence, or a word inside its own example.
  assert.deepEqual(cloze.candidates(sentence).map(c => [c.blank, c.term, c.reading, c.meaning]), [[1, 'كيف', 'keef', 'How'], [2, 'حضرتك', 'ḥaḍərtak', 'you']]);
  const house = Object.values(state.items).find(i => i.fields?.term === 'بيت');
  assert.deepEqual(cloze.candidates(house).map(c => [c.term, c.at]), [['بيت', 0]]);
  assert.equal(cloze.clozeable(Object.values(state.items).find(i => i.fields?.term === 'شو')), false, 'a word without an example sentence has nothing to blank');
  assert.equal(cloze.clozeable(Object.values(state.items).find(i => i.kind === 'fact')), false);
  // The card: the gap, the rest of the sentence, the reading with the gap hidden, and four choices including the answer.
  const card = trainer.buildCard(state, sentence, Date.now(), () => 0, { cloze: true });
  assert.equal(card.mode, 'cloze'); assert.equal(card.cloze.blank, 1);
  assert.deepEqual([card.cloze.before, card.cloze.after, card.cloze.reading, card.cloze.meaning, card.cloze.hint], ['', ' حضرتك؟', '… ḥaḍərtak?', 'How are you?', 'How']);
  assert.equal(card.cloze.options.length, 4); assert.ok(card.cloze.options.some(o => o.term === 'كيف'));
  assert.equal(new Set(card.cloze.options.map(o => o.term)).size, 4);
  assert.ok(!card.cloze.options.some(o => o.term === 'حضرتك'), 'the sentence\'s own other word is not offered while the course has other words');
  assert.deepEqual(card.typed.accept, ['كيف', 'keef']);
  // The gap moves: the block used last time is unlikely next time.
  sentence.cloze = { last: 1 };
  assert.equal(cloze.chooseBlank(state, sentence, () => 0.5).blank, 2);
  delete sentence.cloze;
  // A word's example: the word is cut out of it.
  const wordCard = trainer.buildCard(state, house, Date.now(), () => 0, { cloze: true });
  assert.deepEqual([wordCard.cloze.before, wordCard.cloze.after, wordCard.cloze.meaning, wordCard.cloze.answer.term], ['', 'ي كبير', 'my house is big', 'بيت']);
  // Sentences are practised in the sentence sitting only: the word sitting never shows a gap, and never shows the sentence.
  assert.ok(!trainer.modesFor(sentence, state.settings.tts).includes('cloze'));
  assert.ok(trainer.sentenceCard(sentence)); assert.ok(!trainer.sentenceCard(house));
  assert.ok(!trainer.scopeItems(state, { kinds: 'vocab' }).includes(sentence), 'a sentence leaves the word sitting');
  assert.ok(trainer.scopeItems(state, { kinds: 'vocab', cloze: true }).includes(sentence));
  assert.equal(trainer.queue(state, { kinds: 'vocab', cloze: true }, Date.now()).fresh[0], sentence, 'a lesson sentence is ready at once');
  // A word's example waits until the word itself has been met, then runs on a schedule of its own.
  let view = await host.call('get-state');
  assert.deepEqual(view.courses[0].review.cloze, { total: 1, due: 0, fresh: 0 }); assert.equal(view.review.cloze.total, 1);
  assert.equal((await host.call('next-card', { courseId: course.id, cloze: true })).total, 0);
  await host.call('rate-card', { itemId: house.id, mode: 'production', rating: 3, requestId: 'w1', courseId: course.id, kinds: 'vocab' });
  const word = (await host.call('list-items', { courseId: course.id })).find(i => i.id === house.id);
  assert.equal(word.schedule.state, 1);
  view = await host.call('get-state');
  assert.deepEqual(view.courses[0].review.cloze, { total: 1, due: 0, fresh: 1 });
  let next = await host.call('next-card', { courseId: course.id, cloze: true });
  assert.equal(next.total, 1); assert.equal(next.card.mode, 'cloze'); assert.equal(next.card.itemId, house.id); assert.equal(next.card.isNew, true);
  next = await host.call('rate-card', { itemId: house.id, mode: 'cloze', rating: 4, blank: next.card.cloze.blank, requestId: 'c1', courseId: course.id, cloze: true });
  assert.equal(next.card, null); assert.equal(next.rated.before, 'new'); assert.notEqual(next.rated.after, 'new');
  const after = (await host.call('list-items', { courseId: course.id })).find(i => i.id === house.id);
  assert.equal(after.context.state, 2, 'the sentence schedule moved');
  assert.deepEqual(after.schedule, word.schedule, 'the word schedule did not');
  assert.equal((await host.call('next-card', { courseId: course.id, kinds: 'vocab' })).total, 4, 'the words are still waiting in the word sitting');
  const practice = await host.call('practice-cards', { courseId: course.id, cloze: true });
  assert.equal(practice.cards.length, 1); assert.ok(practice.cards.every(c => c.mode === 'cloze'));
});

test('review fixes: a tagging reply that skips words is not asked again, imports keep same-spelt words apart, gaps respect word edges', async t => {
  const cloze = require('../src/cloze.cjs');
  const { host, course } = await list(t);
  await host.call('import-items', { courseId: course.id, text: 'את\tyou (to a woman)\tat\nאת\t(object marker)\tet\nאת\tyou (to a woman)\tat' });
  assert.equal((await host.call('list-items', { courseId: course.id })).length, 2, 'same spelling, different word: both kept; the true repeat is left out');
  await host.call('next-card', { courseId: course.id, kinds: 'vocab' });
  await new Promise(resolve => setImmediate(resolve));
  const task = host.pendingTask('tag-words-v1'); assert.ok(task);
  await host.finish(task.id, 'succeeded', { forms: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.tasks.size, 1, 'an empty reply does not start the same batch again');
  assert.equal((await host.call('next-card', { courseId: course.id, kinds: 'vocab' })).tagging, false);

  const gap = (term, example) => { const [c] = cloze.candidates({ kind: 'vocab', fields: { term, example } }); return c ? `${example.slice(0, c.at)}_${example.slice(c.at + c.term.length)}` : null; };
  assert.equal(gap('a', 'I have a cat'), 'I have _ cat');
  assert.equal(gap('في', 'شفت فيلم في البيت'), 'شفت فيلم _ البيت');
  assert.equal(gap('בית', 'הבית גדול'), 'ה_ גדול');
  assert.equal(gap('cat', 'two cats'), 'two _s');
  assert.equal(gap('cat', 'the bobcat ran'), null);
  assert.equal(gap('في', 'شفت فيلم'), null);
  // A block written in two places cannot be one gap.
  assert.deepEqual(cloze.candidates({ kind: 'vocab', fields: {}, sentence: { target: '[ma]1 [baddi]2 [sh]1 [shi]3' } }).map(c => c.term), ['baddi', 'shi']);
});

test('review fixes: a repeated lesson still counts as taken, so its unit is not planned over', () => {
  const domain = require('../src/domain.cjs');
  assert.equal(domain.lessonTaken({ status: 'todo', session: null, pastChatIds: [] }), false);
  assert.equal(domain.lessonTaken({ status: 'todo', session: null, pastChatIds: ['chat_old'] }), true, '"Repeat lesson" puts the status back, not the history');
  assert.equal(domain.lessonTaken({ status: 'done', session: null, pastChatIds: [] }), true);
  const unit = { lessons: [{ status: 'todo', session: null, pastChatIds: ['chat_old'] }], quiz: { attempts: [] } };
  assert.equal(domain.started({ modules: [{ units: [unit] }] }), true);
});

test('concepts are reviewed as questions the app marks, written once in the background', async t => {
  const { cleanVariants } = require('../src/variants.cjs');
  const answers = require('../src/answers.cjs');
  const { host, course } = await list(t);
  await host.call('add-item', { courseId: course.id, item: { kind: 'pattern', prompt: 'Chain rule', answer: 'Outer derivative times inner derivative.' } });
  await host.call('add-item', { courseId: course.id, item: { kind: 'fact', prompt: 'Capital of Syria?', answer: 'Damascus' } });
  const [rule, fact] = await host.call('list-items', { courseId: course.id });
  // The first concept sitting starts the writer; until it is done the card is a plain one.
  let next = await host.call('next-card', { courseId: course.id, kinds: 'concepts' });
  assert.equal(next.card.mode, 'recall'); assert.deepEqual(next.questions, { writing: true, error: null });
  const task = host.pendingTask('write-variants-v1'); assert.ok(task);
  assert.match(task.prompt, /1\. \[pattern\][\s\S]*Prompt: Chain rule[\s\S]*2\. \[fact\]/);
  await host.finish(task.id, 'succeeded', { items: [{ n: 1, variants: [
    { type: 'choice', question: 'Differentiate $(2x+1)^3$.', options: ['$6(2x+1)^2$', '$3(2x+1)^2$', '$6x(2x+1)^2$', '$(2x+1)^2$'], answer: 0, why: 'Outer 3(…)², inner 2.' },
    { type: 'typed', question: 'If $y=(3x)^2$, what is $y\'(1)$?', accept: ['18'], why: '2·3x·3 at x = 1.' },
    { type: 'choice', question: 'Broken key', options: ['a', 'b', 'c'], answer: 7, why: '' },
    { type: 'choice', question: 'Repeated options', options: ['a', 'a ', 'c'], answer: 0, why: '' },
    { type: 'typed', question: 'No key', accept: [], why: '' },
  ] }] });
  await new Promise(resolve => setImmediate(resolve));
  const saved = await host.call('list-items', { courseId: course.id });
  assert.deepEqual(saved.find(i => i.id === rule.id).variants.map(v => [v.id, v.type]), [['v1', 'choice'], ['v2', 'typed']], 'questions the app could not mark are dropped');
  assert.equal(saved.find(i => i.id === fact.id).variants, undefined); assert.equal(saved.find(i => i.id === fact.id).variantsChecked, true);
  assert.equal(host.tasks.size, 1, 'a concept the reply skipped is not sent again');
  next = await host.call('next-card', { courseId: course.id, kinds: 'concepts' });
  assert.deepEqual(next.questions, { writing: false, error: null });
  assert.equal(next.card.itemId, rule.id); assert.equal(next.card.mode, 'apply');
  const first = next.card.apply;
  if (first.type === 'choice') { assert.equal(first.options.length, 4); assert.deepEqual(first.options.filter(o => o.right).map(o => o.text), ['$6(2x+1)^2$']); }
  else assert.deepEqual(first.accept, ['18']);
  assert.match(next.card.back.text, /Chain rule[\s\S]*Outer derivative/);
  // The next time the same concept comes up it asks the other question.
  await host.call('rate-card', { itemId: rule.id, mode: 'apply', rating: 1, variant: first.id, requestId: 'a1', courseId: course.id, kinds: 'concepts' });
  const again = (await host.call('practice-cards', { courseId: course.id, kinds: 'concepts' })).cards.find(c => c.itemId === rule.id);
  assert.equal(again.mode, 'apply'); assert.notEqual(again.apply.id, first.id);
  assert.equal((await host.call('practice-cards', { courseId: course.id, kinds: 'concepts' })).cards.find(c => c.itemId === fact.id).mode, 'recall', 'a concept without questions stays a plain card');
  // Asking for a fresh set clears the old one and starts the writer again; a failure is reported and not retried at once.
  assert.deepEqual(await host.call('rewrite-variants', { itemId: rule.id }), { started: true });
  const retry = host.pendingTask('write-variants-v1');
  await host.finish(retry.id, 'failed', undefined, { code: 'timeout', message: 'timed out' });
  await new Promise(resolve => setImmediate(resolve));
  next = await host.call('next-card', { courseId: course.id, kinds: 'concepts' });
  assert.equal(next.questions.writing, false); assert.match(next.questions.error, /failed \(timed out\)/);
  assert.equal(host.pendingTask('write-variants-v1'), undefined);
  // Typed answers: a number may be written another way; words are compared as elsewhere.
  assert.equal(cleanVariants([{ type: 'typed', question: 'q', accept: ['0.25', '0.25', ''], why: '' }])[0].accept.length, 1);
  for (const [key, given, right] of [['0.25', '1/4', true], ['0.25', '0,25', true], ['0.25', '25%', true], ['18', '18.0', true], ['18', '19', false], ['1,000', '1000', true], ['-3', '−3', true], ['Damascus', 'damascus.', true], ['Damascus', 'Aleppo', false], ['12', '3 m', false]]) assert.equal(answers.answerMatches([key], given), right, `${key} / ${given}`);
});
