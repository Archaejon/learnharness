'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { activate } = require('../src/backend.cjs');
const { fakeHost, outline } = require('./helpers.cjs');
const sources = require('../src/sources.cjs');
const { splitText } = require('../src/input.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
/** A stand-in for the network: a map from URL substring to an answer (or a function of the URL). */
function net(routes) {
  const calls = [];
  const fetch = async (url) => { calls.push(String(url)); for (const [part, answer] of Object.entries(routes)) if (String(url).includes(part)) return typeof answer === 'function' ? answer(String(url)) : answer; return json({ error: 'not found' }, 404); };
  return { fetch, calls };
}
async function course(t, routes = {}, language = 'ar-SY') {
  const host = fakeHost(t), network = net(routes);
  host.ctx.fetch = network.fetch; activate(host.ctx);
  const created = await host.call('create-course', { goal: 'Learn' });
  host.sessions.push({ id: 'chat_intake', title: created.title });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_intake' });
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline({ targetLanguage: language, level: 'A2' }));
  await tick();
  return { host, network, courseId: created.courseId };
}

test('text helpers: Sefaria markup, nested footnotes, cantillation, page text, splitting, coverage', () => {
  const raw = '<big>בְּ</big>רֵאשִׁ֖ית בָּרָ֣א<sup class="footnote-marker">a</sup><i class="footnote"><b>When</b> <i>inner</i> note</i> אֱלֹהִ֑ים&thinsp;<b>׀</b> <span class="mam-spi-pe">{פ}</span>';
  assert.equal(sources.cleanSefaria(raw), 'בְּרֵאשִׁית בָּרָא אֱלֹהִים ׀');
  assert.match(sources.cleanSefaria(raw, { cantillation: true }), /רֵאשִׁ֖ית/);
  assert.equal(sources.cleanSefaria('God said<sup class="footnote-marker">*</sup><i class="footnote">Lit. <i>x</i></i> to Abram &amp; went'), 'God said to Abram & went');
  const page = sources.pageText('<html><head><title> A  story </title><style>p{}</style></head><body><nav>Menu</nav><article><h1>Heading</h1><p>First line.</p><script>x()</script><p>Second&nbsp;line.</p></article><footer>foot</footer></body></html>');
  assert.deepEqual(page, { title: 'A story', text: 'Heading\nFirst line.\nSecond line.' });
  assert.deepEqual(splitText('One.\n\n  Two  lines. '), ['One.', 'Two lines.']);
  assert.ok(splitText(`${'word '.repeat(60)}. ${'more '.repeat(60)}.`).length >= 2, 'long lines are cut at sentence ends');
  assert.deepEqual(sources.coverage('هي بتحكي عربي شويه', new Set(['هي', 'عربي'])), { words: 4, known: 2, share: 0.5, unknown: ['بتحكي', 'شويه'] });
  assert.equal(sources.coverage('والبيت عالسوق وكتاب', new Set(['بيت', 'سوق'])).known, 2, 'attached particles and the article do not hide a known word');
  assert.equal(sources.holds('ובבית', new Set(['בית'])), true); assert.equal(sources.holds('لب', new Set(['ب'])), false);
  assert.equal(sources.tatoebaCode('ar-SY'), 'apc'); assert.equal(sources.tatoebaCode('fa-IR'), 'pes'); assert.equal(sources.tatoebaCode('xx'), null);
  assert.deepEqual(sources.sourcesFor('he'), { tatoeba: true, sefaria: true, quran: false, page: true });
  assert.equal(sources.sourcesFor('ar-SY').quran, true);
});

test('Sefaria: aligned segments with per-verse refs, licences kept, ranges across chapters, friendly errors', async t => {
  const body = { ref: 'Genesis 1:31-2:1', isSpanning: true, spanningRefs: ['Genesis 1:31', 'Genesis 2:1'], next: 'Genesis 3', sections: ['1', '31'], textDepth: 2, versions: [
    { isPrimary: true, language: 'he', actualLanguage: 'he', versionTitle: 'Masorah', license: 'CC-BY-SA', text: [['וַיַּ֤רְא אֱלֹהִים֙'], ['וַיְכֻלּ֛וּ']] },
    { language: 'en', versionTitle: 'JPS', license: 'CC-BY-NC', text: [['And God saw<sup class="footnote-marker">a</sup><i class="footnote">note</i>'], ['Finished']] },
  ] };
  const { host, network, courseId } = await course(t, { '/api/v3/texts/Genesis_1%3A31-2%3A1': json(body), '/api/v3/texts/Nowhere': json({ error: 'x' }, 404), '/api/name/': json({ is_ref: true, ref: 'Genesis 1', completions: ['Genesis', 'Genesis Rabbah'] }) }, 'he');
  const { reading, coverage } = await host.call('input-preview', { courseId, source: 'sefaria', ref: 'Genesis 1:31-2:1' });
  assert.deepEqual(reading.segments, [{ ref: 'Genesis 1:31', target: 'וַיַּרְא אֱלֹהִים', meaning: 'And God saw' }, { ref: 'Genesis 2:1', target: 'וַיְכֻלּוּ', meaning: 'Finished' }]);
  assert.match(reading.attribution, /Sefaria.*Masorah \(CC-BY-SA\).*JPS \(CC-BY-NC\)/);
  assert.equal(reading.next, 'Genesis 3'); assert.equal(coverage.words, 3);
  assert.match(network.calls.at(-1), /version=primary&version=translation/);
  await assert.rejects(host.call('input-preview', { courseId, source: 'sefaria', ref: 'Nowhere' }), /nothing at that reference/);
  assert.deepEqual(await host.call('input-names', { query: 'Gen' }), ['Genesis 1', 'Genesis', 'Genesis Rabbah']);
  // Saving, opening (with unknown words marked), timing, finishing and deleting.
  const saved = await host.call('input-save', { courseId, reading });
  assert.equal(saved.library.readings.length, 1); assert.equal(saved.library.readings[0].title, 'Genesis 1:31-2:1'); assert.equal(saved.library.level, 'A2');
  const opened = await host.call('input-open', { readingId: saved.readingId });
  assert.deepEqual(opened.reading.segments[1].unknown, ['ויכלו']);
  assert.ok(fs.existsSync(path.join(host.dataDirectory, 'readings', `${saved.readingId}.json`)));
  await host.call('input-progress', { readingId: saved.readingId, seconds: 90 });
  const done = await host.call('input-progress', { readingId: saved.readingId, seconds: 30, finished: true });
  assert.equal(done.seconds, 120); assert.ok(done.finishedAt);
  const state = await host.call('get-state');
  assert.deepEqual(state.courses[0].input, { readings: 1, finished: 1, seconds: 120, working: false, videos: 0, watched: 0, videoSeconds: 0 }); assert.equal(state.courses[0].level, 'A2');
  // A text marked as read teaches its words: the same passage now counts as fully known.
  assert.equal((await host.call('input-library', { courseId })).readings[0].coverage, 1);
  assert.equal((await host.call('input-delete', { readingId: saved.readingId })).readings.length, 0);
  assert.ok(!fs.existsSync(path.join(host.dataDirectory, 'readings', `${saved.readingId}.json`)));
  await assert.rejects(host.call('input-open', { readingId: saved.readingId }), /no longer exists/);
  assert.equal((await host.call('input-set-level', { courseId, level: 'B1' })).level, 'B1');
  await assert.rejects(host.call('input-set-level', { courseId, level: 'Z9' }), /A1 to C2/);
});

test('Quran: verse ranges with transliteration; Tatoeba: sentences ranked by how much is known; busy services are retried', async t => {
  const edition = (identifier, texts) => ({ edition: { identifier }, englishName: 'Al-Ikhlaas', ayahs: texts.map((text, i) => ({ numberInSurah: i + 1, text })) });
  let busy = 1;
  const { host, network, courseId } = await course(t, {
    '/v1/surah/112/': json({ data: [edition('quran-uthmani', ['قُلْ هُوَ', 'ٱللَّهُ ٱلصَّمَدُ', 'ثالث', 'رابع']), edition('en.sahih', ['Say', 'The Refuge', 'Three', 'Four']), edition('en.transliteration', ['Qul huwa', 'Allah <u>hus</u>-samad', 'c', 'd'])] }),
    'api.tatoeba.org': () => (busy-- > 0 ? json({}, 503) : json({ paging: { total: 148 }, data: [
      { id: 1, text: 'هي بتحكي عربي شويه.', owner: 'a', translations: [{ lang: 'eng', text: 'She speaks a little Arabic.' }] },
      { id: 4, text: 'Shou hada?', translations: [{ lang: 'eng', text: 'What is this?' }] },
      { id: 2, text: 'هي عربي', owner: 'b', translations: [[{ lang: 'eng', text: 'She is Arab.' }]] },
      { id: 3, text: 'بلا ترجمة', translations: [] },
    ] })),
  });
  const { reading } = await host.call('input-preview', { courseId, source: 'quran', ref: '112:2-3' });
  assert.equal(reading.title, 'Al-Ikhlaas (112), verses 2–3'); assert.equal(reading.url, 'https://quran.com/112/2-3');
  assert.deepEqual(reading.segments[0], { ref: '112:2', target: 'ٱللَّهُ ٱلصَّمَدُ', reading: 'Allah hus-samad', meaning: 'The Refuge' });
  await assert.rejects(host.call('input-preview', { courseId, source: 'quran', ref: '200' }), /1 to 114/);
  await assert.rejects(host.call('input-preview', { courseId, source: 'quran', ref: '112:9' }), /outside it/);
  const found = await host.call('input-preview', { courseId, source: 'tatoeba', maxWords: 6 });
  assert.equal(found.code, 'apc'); assert.equal(found.total, 148);
  assert.deepEqual(found.sentences.map(s => s.ref), ['#2', '#1'], 'untranslated and Latin-script rows are dropped; nothing is known yet, so shorter comes first');
  assert.match(network.calls.at(-1), /lang=apc.*word_count=3-6/);
  assert.equal(network.calls.filter(u => u.includes('tatoeba')).length, 2, 'one retry after the 503');
  const saved = await host.call('input-save', { courseId, reading: { source: 'tatoeba', title: 'Sentences', segments: found.sentences.map(s => ({ ref: s.ref, target: s.target, meaning: s.meaning })), attribution: 'Tatoeba, CC BY 2.0 FR' } });
  assert.equal(saved.library.readings[0].segments, 2);
  await assert.rejects(host.call('input-save', { courseId, reading: { source: 'other', title: 'x', segments: [{ target: 'x' }] } }), /Unknown source/);
});

test('pasted text: own translation must line up; model translation and written passages run as background jobs', async t => {
  const { host, courseId } = await course(t, { 'example.org/story': json('<html><title>Story</title><body><article><p>Line one of the story text here.</p><p>Line two of the story.</p></article></body></html>') });
  const fetched = await host.call('input-preview', { courseId, source: 'page', url: 'https://example.org/story' });
  assert.equal(fetched.page.title, 'Story'); assert.match(fetched.page.text, /Line one[\s\S]*Line two/);
  await assert.rejects(host.call('input-preview', { courseId, source: 'page', url: 'http://localhost:3000/x' }), /this computer or network/);
  await assert.rejects(host.call('input-paste', { courseId, title: 'T', text: 'a\nb', translation: 'only one' }), /1 lines but the text has 2/);
  const own = await host.call('input-paste', { courseId, title: 'Mine', text: 'سطر\nسطرين', translation: 'One\nTwo' });
  assert.equal(own.library.readings[0].translated, true); assert.equal(own.library.readings[0].machine, false);
  // Model translation.
  const queued = await host.call('input-paste', { courseId, title: 'Story', text: 'سطر\nسطرين', translate: true, url: 'https://example.org/story' });
  assert.equal(queued.library.jobs[0].status, 'working');
  const gloss = host.pendingTask('gloss-text-v1');
  assert.match(gloss.prompt, /1\. سطر\n2\. سطرين/);
  await host.finish(gloss.id, 'succeeded', { segments: [{ n: 1, meaning: 'A line', reading: 'saṭr' }, { n: 2, meaning: 'Two lines' }] });
  let library = await host.call('input-library', { courseId });
  assert.equal(library.jobs.length, 0);
  const story = library.readings.find(r => r.title === 'Story');
  assert.equal(story.machine, true); assert.equal(story.source, 'page');
  const opened = await host.call('input-open', { readingId: story.id });
  assert.deepEqual(opened.reading.segments[0], { target: 'سطر', meaning: 'A line', reading: 'saṭr', unknown: ['سطر'], words: [{ text: 'سطر', key: 'سطر', status: 'new', known: false }] });
  assert.equal(opened.unglossed, 2);
  assert.match(opened.reading.attribution, /example\.org.*not checked/);
  // A written passage; failure is shown and can be dismissed.
  const first = await host.call('input-generate', { courseId, newWords: 3 });
  const passage = host.pendingTask('graded-passage-v1');
  assert.match(passage.prompt, /New words allowed: at most 3/); assert.match(passage.prompt, /Level: A2/); assert.match(passage.prompt, /ar-SY/);
  await host.finish(passage.id, 'failed', undefined, { code: 'timeout', message: 'timed out' });
  library = await host.call('input-library', { courseId });
  assert.match(library.jobs[0].error, /timed out/);
  assert.equal((await host.call('input-dismiss-job', { courseId, jobId: first.jobId })).jobs.length, 0);
  await host.call('input-generate', { courseId });
  const again = host.pendingTask('graded-passage-v1');
  await host.finish(again.id, 'succeeded', { title: 'At the market', segments: [1, 2, 3, 4].map(n => ({ target: `جملة ${n}`, reading: `jumle ${n}`, meaning: `Sentence ${n}` })), newWords: [{ term: 'جملة', meaning: 'sentence' }], questions: [{ question: 'What?', answer: 'This.' }, { question: 'Who?', answer: 'Them.' }] });
  library = await host.call('input-library', { courseId });
  const written = library.readings.find(r => r.source === 'generated');
  assert.equal(written.title, 'At the market'); assert.equal(written.machine, true);
  const read = await host.call('input-open', { readingId: written.id });
  assert.equal(read.coverage.share, 0.5, 'a written passage is taught material except for its declared new words');
  assert.deepEqual(read.reading.segments[0].words, [{ text: 'جملة', key: 'جملة', status: 'new', known: false }, { text: '1', key: '1', status: 'known', known: true }]);
  assert.equal(read.reading.questions.length, 2); assert.deepEqual(read.reading.newWords, [{ term: 'جملة', meaning: 'sentence' }]);
  // The reader, LingQ-style: look new words up with one model call, keep one for review, tick another off as known.
  host.answers.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Here: {"words":[{"n":1,"meaning":"a line","reading":"saṭr"},{"n":2,"meaning":"two lines","reading":"saṭrēn","base":"سطر"}]}' }] });
  assert.deepEqual(await host.call('input-lookup', { readingId: story.id }), { added: 2, left: 0 });
  assert.match(host.completions.at(-1).context.messages[0].content, /Language: ar-SY[\s\S]*1\. سطر\n2\. سطرين/);
  let page = await host.call('input-open', { readingId: story.id });
  assert.deepEqual(page.reading.segments[1].words[0].gloss, { meaning: 'two lines', reading: 'saṭrēn', base: 'سطر' }); assert.equal(page.unglossed, 0); assert.equal(page.reading.glossary, undefined);
  assert.deepEqual(await host.call('input-lookup', { readingId: story.id }), { added: 0, left: 0 }, 'nothing is asked twice');
  await host.call('add-item', { courseId, item: { kind: 'vocab', prompt: 'a line', answer: 'سطر', fields: { term: 'سطر', meaning: 'a line', reading: 'saṭr', language: 'ar-SY' } } });
  await host.call('input-mark-known', { readingId: story.id, words: ['سطرين،'] });
  page = await host.call('input-open', { readingId: story.id });
  assert.equal(page.reading.segments[0].words[0].status, 'learning'); assert.equal(page.reading.segments[0].words[0].item.meaning, 'a line');
  assert.deepEqual([page.reading.segments[1].words[0].status, page.reading.segments[1].words[0].marked], ['known', true]);
  assert.equal(page.coverage.share, 0.5, 'a card that has not been reviewed yet does not count as held; a word ticked off does');
  await host.call('input-mark-known', { readingId: story.id, words: ['سطرين'], known: false });
  assert.equal((await host.call('input-open', { readingId: story.id })).reading.segments[1].words[0].status, 'new');
  // Words read and listening are counted.
  await host.call('input-progress', { readingId: story.id, seconds: 30, finished: true });
  await host.call('input-progress', { readingId: story.id, seconds: 0, listened: true, listenSeconds: 12 });
  library = await host.call('input-library', { courseId });
  assert.deepEqual([library.wordsRead, library.listens, library.listenSeconds], [2, 1, 12]);
  // Deleting the course removes its readings and their files.
  await host.call('delete-course', { courseId });
  assert.deepEqual(fs.readdirSync(path.join(host.dataDirectory, 'readings')), []);
});
