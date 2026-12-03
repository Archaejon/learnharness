'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { activate } = require('../src/backend.cjs');
const { fakeHost, outline } = require('./helpers.cjs');
const videos = require('../src/videos.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
function net(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ url: String(url), headers: init.headers ?? {} }); for (const [part, answer] of Object.entries(routes)) if (String(url).includes(part)) return typeof answer === 'function' ? answer(String(url)) : answer; return json({ error: 'not found' }, 404); };
  return { fetch, calls };
}
async function course(t, routes = {}, language = 'fa', level = 'A2') {
  const host = fakeHost(t), network = net(routes);
  host.ctx.fetch = network.fetch; activate(host.ctx);
  const created = await host.call('create-course', { goal: 'Learn' });
  host.sessions.push({ id: 'chat_intake', title: created.title });
  await host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_intake' });
  await host.tool('chat_intake', 'teacher', 'course_save_outline', outline({ targetLanguage: language, ...(level ? { level } : {}) }));
  await tick();
  return { host, network, courseId: created.courseId };
}
const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', C = 'ccccccccccc', CHANNEL = 'UC4S18uu3qM85XqP2ms6oiCA';
const entry = (id, title) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><yt:channelId>${CHANNEL}</yt:channelId><title>${title}</title><author><name>Sohi &amp; friends</name></author><published>2026-12-01T11:45:12+00:00</published></entry>`;
const FEED = `<?xml version="1.0"?><feed><title>Persian With Sohi</title><author><name>Persian With Sohi</name></author>${entry(A, 'Easy story for Absolute Beginners (Ep.12)')}${entry(B, 'A walk in Tehran | B1 listening')}${entry('bad', 'broken')}</feed>`;

test('links, stated levels, durations, feeds and starter lists', () => {
  assert.deepEqual(videos.parseLink(`https://www.youtube.com/watch?v=${A}&list=PL123&t=10`), { kind: 'video', videoId: A });
  assert.deepEqual(videos.parseLink(`youtu.be/${A}?si=x`), { kind: 'video', videoId: A });
  assert.deepEqual(videos.parseLink(`https://m.youtube.com/shorts/${A}`), { kind: 'video', videoId: A });
  assert.deepEqual(videos.parseLink(A), { kind: 'video', videoId: A });
  assert.deepEqual(videos.parseLink('https://www.youtube.com/playlist?list=PL3eQQpsYNiUqFeyPUpKSgkhsgvuw3uDAK'), { kind: 'playlist', playlistId: 'PL3eQQpsYNiUqFeyPUpKSgkhsgvuw3uDAK' });
  assert.deepEqual(videos.parseLink(`https://www.youtube.com/channel/${CHANNEL}/videos`), { kind: 'channel', channelId: CHANNEL });
  assert.deepEqual(videos.parseLink('https://www.youtube.com/@PersianWithSohi'), { kind: 'handle', handle: '@PersianWithSohi' });
  assert.deepEqual(videos.parseLink('https://stmegi.com/juhuri/video-lessons'), { kind: 'link', url: 'https://stmegi.com/juhuri/video-lessons', host: 'stmegi.com' });
  assert.throws(() => videos.parseLink('https://www.youtube.com/watch?v=short'), /no video/);
  assert.throws(() => videos.parseLink('javascript:alert(1)'), /http/);
  assert.throws(() => videos.parseLink('https://www.youtube.com/feed/library'), /not a video/);
  for (const [title, level] of [['Persian A2 story', 'A2'], ['Listening (A0)', 'A1'], ['For Absolute Beginners', 'A1'], ['Upper-intermediate chat', 'B2'], ['Intermediate Hebrew', 'B1'], ['Low intermediate', 'A2'], ['Advanced news', 'C1'], ['VITAMIN B12 and you', null], ['A walk', null]]) assert.equal(videos.levelFromTitle(title), level, title);
  assert.equal(videos.durationSeconds('PT1H2M3S'), 3723); assert.equal(videos.durationSeconds('PT45S'), 45); assert.equal(videos.durationSeconds('x'), null);
  const feed = videos.parseFeed(FEED);
  assert.equal(feed.title, 'Persian With Sohi'); assert.equal(feed.videos.length, 2);
  assert.deepEqual(feed.videos[0], { videoId: A, title: 'Easy story for Absolute Beginners (Ep.12)', channel: 'Sohi & friends', channelId: CHANNEL, published: '2026-12-01T11:45:12+00:00' });
  assert.ok(videos.startersFor('ar-SY').some(s => s.name === 'Hob Learning')); assert.equal(videos.startersFor('ar-EG').length, 0);
  assert.equal(videos.startersFor('hbo').length, 1); assert.equal(videos.startersFor('jdt')[0].kind, 'link'); assert.deepEqual(videos.startersFor(null), []);
  for (const tag of ['ar-SY', 'fa', 'he', 'hbo', 'jdt']) for (const s of videos.startersFor(tag)) assert.doesNotThrow(() => { const parsed = videos.parseLink(s.kind === 'channel' ? `https://www.youtube.com/channel/${s.ref}` : s.kind === 'playlist' ? `https://www.youtube.com/playlist?list=${s.ref}` : s.ref); assert.equal(parsed.kind, s.kind); }, s.name);
});

test('without a key: one video by oEmbed, a channel by its feed, starters, adding, watching, placing by feel', async t => {
  const { host, network, courseId } = await course(t, {
    [`oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${C}`)}`]: json({ title: 'A   plain  video', author_name: 'Someone' }),
    'oembed?': json('Bad Request', 400),
    'feeds/videos.xml?channel_id=': json(FEED),
  });
  let library = await host.call('video-library', { courseId });
  assert.equal(library.hasKey, false); assert.equal(library.level, 'A2'); assert.deepEqual(library.videos, []);
  assert.deepEqual(library.starters.map(s => s.id), ['sohi', 'parisa', 'holidays', 'deep']);
  // One video: title and channel from oEmbed; no level stated.
  const one = await host.call('video-preview', { courseId, url: `https://youtu.be/${C}` });
  assert.deepEqual(one.videos, [{ videoId: C, title: 'A plain video', channel: 'Someone', channelId: null, thumbnail: `https://i.ytimg.com/vi/${C}/mqdefault.jpg`, level: null, levelSource: null, have: false }]);
  await assert.rejects(host.call('video-preview', { courseId, url: `https://youtu.be/${A}` }), /no video at that address/);
  await assert.rejects(host.call('video-preview', { courseId, url: 'https://www.youtube.com/@PersianWithSohi' }), /needs a YouTube key/);
  await assert.rejects(host.call('video-search', { courseId, query: 'persian' }), /needs a YouTube Data API key/);
  assert.deepEqual(await host.call('video-preview', { courseId, url: 'https://www.aparat.com/v/abc' }), { kind: 'link', link: { url: 'https://www.aparat.com/v/abc', title: 'www.aparat.com' } });
  // A starter channel: newest uploads from the public feed; the title's own level wins over the channel's.
  const starter = await host.call('video-starter', { courseId, starterId: 'sohi' });
  assert.equal(starter.latestOnly, true); assert.equal(starter.title, 'Persian With Sohi');
  assert.deepEqual(starter.videos.map(v => [v.videoId, v.level, v.levelSource]), [[A, 'A1', 'title'], [B, 'B1', 'title']]);
  assert.match(network.calls.at(-1).url, new RegExp(`feeds/videos\\.xml\\?channel_id=${CHANNEL}$`));
  await assert.rejects(host.call('video-starter', { courseId, starterId: 'hob' }), /not offered/);
  // Adding: duplicates are skipped; a non-YouTube address is kept as a link.
  const added = await host.call('video-add', { courseId, videos: [...starter.videos, { ...one.videos[0], level: 'A2' }, { url: 'https://www.aparat.com/v/abc', title: 'Aparat clip' }] });
  assert.equal(added.added, 4);
  assert.equal((await host.call('video-add', { courseId, videos: [starter.videos[0], { url: 'https://www.aparat.com/v/abc' }] })).added, 0);
  await assert.rejects(host.call('video-add', { courseId, videos: [{ videoId: 'nope' }] }), /Invalid video/);
  await assert.rejects(host.call('video-add', { courseId, videos: [{ url: `https://youtu.be/${A}` }] }), /by their video address/);
  library = await host.call('video-library', { courseId });
  // The learner is A2: right level first, then easier, then unlabelled, then harder.
  assert.deepEqual(library.videos.map(v => [v.title, v.level, v.fit]), [['A plain video', 'A2', 0], ['Easy story for Absolute Beginners (Ep.12)', 'A1', -1], ['Aparat clip', null, null], ['A walk in Tehran | B1 listening', 'B1', 1]]);
  assert.equal((await host.call('video-preview', { courseId, url: `https://youtu.be/${C}` })).videos[0].have, true);
  const hard = library.videos[3], link = library.videos[2];
  assert.equal(link.provider, 'link'); assert.equal(link.videoId, null);
  // Watching: time adds up, the position is remembered, finishing resets it.
  const opened = await host.call('video-open', { videoId: hard.id });
  assert.ok(opened.video.openedAt); assert.equal(opened.level, 'A2');
  await host.call('video-progress', { videoId: hard.id, seconds: 100, position: 95.4, duration: 600.2 });
  let now = await host.call('video-progress', { videoId: hard.id, seconds: 20, position: 130 });
  assert.deepEqual([now.seconds, now.position, now.duration, now.finishedAt], [120, 130, 600, null]);
  now = await host.call('video-progress', { videoId: hard.id, seconds: 0, finished: true });
  assert.ok(now.finishedAt); assert.equal(now.position, 0);
  assert.equal((await host.call('video-progress', { videoId: hard.id, seconds: 1e9 })).seconds, 120 + 4 * 3600, 'one report is capped');
  // "Too hard" places it one above the learner; "right" at the learner's level; a direct choice wins.
  assert.deepEqual((({ level, levelSource, feel, fit }) => [level, levelSource, feel, fit])(await host.call('video-feel', { videoId: hard.id, feel: 'hard' })), ['B1', 'you', 'hard', 1]);
  assert.equal((await host.call('video-feel', { videoId: hard.id, feel: 'right' })).level, 'A2');
  assert.equal((await host.call('video-feel', { videoId: hard.id, feel: 'easy' })).level, 'A1');
  await assert.rejects(host.call('video-feel', { videoId: hard.id, feel: 'meh' }), /Choose/);
  const updated = await host.call('video-update', { videoId: hard.id, level: 'C1', notes: 'About bread.' });
  assert.deepEqual([updated.level, updated.notes, updated.fit], ['C1', 'About bread.', 1]);
  await assert.rejects(host.call('video-update', { videoId: hard.id, level: 'Z9' }), /A1 to C2/);
  // Totals reach the course map; deleting a video and deleting the course both clean up.
  const state = await host.call('get-state');
  assert.deepEqual(state.courses[0].input, { readings: 0, finished: 0, seconds: 0, working: false, videos: 4, watched: 1, videoSeconds: 120 + 4 * 3600 });
  assert.equal((await host.call('video-delete', { videoId: link.id })).videos.length, 3);
  await assert.rejects(host.call('video-open', { videoId: link.id }), /no longer in the library/);
  await host.call('delete-course', { courseId });
  await assert.rejects(host.call('video-open', { videoId: hard.id }), /no longer in the library/);
});

test('placing by feel needs the learner’s own level', async t => {
  const { host, courseId } = await course(t, { 'oembed?': json({ title: 'Clip', author_name: 'X' }) }, 'he', null);
  const { videoId } = await host.call('video-add', { courseId, videos: [{ videoId: A, title: 'Clip' }] });
  await assert.rejects(host.call('video-feel', { videoId, feel: 'right' }), /Set your own level/);
  await host.call('input-set-level', { courseId, level: 'C2' });
  assert.equal((await host.call('video-feel', { videoId, feel: 'hard' })).level, 'C2', 'the scale does not run past C2');
});

test('with a key: stored owner-only, sent as a header, handles, uploads with lengths, search and quota errors', async t => {
  const KEY = 'AIzaSyTESTKEY_0123456789abcdefghijklmn';
  let quota = false;
  const { host, network, courseId } = await course(t, {
    '/youtube/v3/channels?': json({ items: [{ snippet: { title: 'Persian With Sohi' }, contentDetails: { relatedPlaylists: { uploads: 'UU4S18uu3qM85XqP2ms6oiCA' } } }] }),
    '/youtube/v3/playlistItems?': json({ nextPageToken: 'x', items: [
      { snippet: { title: 'Story one &amp; two (A2)', videoOwnerChannelTitle: 'Persian With Sohi', videoOwnerChannelId: CHANNEL, resourceId: { videoId: A } } },
      { snippet: { title: 'Private video', resourceId: { videoId: B } } },
    ] }),
    '/youtube/v3/videos?': json({ items: [{ id: A, contentDetails: { duration: 'PT7M5S' } }, { id: C, contentDetails: { duration: 'PT1H' } }] }),
    '/youtube/v3/search?': () => (quota ? json({ error: { message: 'Quota exceeded', errors: [{ reason: 'quotaExceeded' }] } }, 403) : json({ items: [{ id: { videoId: C }, snippet: { title: 'Intermediate Persian podcast', channelTitle: 'Pod', channelId: CHANNEL } }, { id: { kind: 'channel' }, snippet: {} }] })),
  });
  await assert.rejects(host.call('video-save-key', { courseId, key: 'short' }), /does not look like/);
  await assert.rejects(host.call('video-save-key', { courseId, key: 'has spaces in the middle of it 12345' }), /does not look like/);
  assert.equal((await host.call('video-save-key', { courseId, key: ` ${KEY} ` })).hasKey, true);
  const file = path.join(host.dataDirectory, 'video-secrets.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(await host.call('get-state')).includes(KEY), 'the key never reaches the frontend');
  const channel = await host.call('video-preview', { courseId, url: 'https://www.youtube.com/@PersianWithSohi' });
  assert.equal(channel.title, 'Persian With Sohi'); assert.equal(channel.more, true);
  assert.deepEqual(channel.videos.map(v => [v.videoId, v.title, v.duration, v.level, v.channelId]), [[A, 'Story one & two (A2)', 425, 'A2', CHANNEL]]);
  const asked = network.calls.find(c => c.url.includes('/channels?'));
  assert.match(asked.url, /forHandle=%40PersianWithSohi/); assert.equal(asked.headers['x-goog-api-key'], KEY); assert.ok(!network.calls.some(c => c.url.includes(KEY)), 'the key is not put in an address');
  const search = await host.call('video-search', { courseId, query: 'persian podcast' });
  assert.deepEqual(search.videos.map(v => [v.videoId, v.duration, v.level, v.levelSource]), [[C, 3600, 'B1', 'title']]);
  assert.match(network.calls.find(c => c.url.includes('/search?')).url, /relevanceLanguage=fa/);
  quota = true;
  await assert.rejects(host.call('video-search', { courseId, query: 'x' }), /daily allowance/);
  assert.equal((await host.call('video-save-key', { courseId, key: '' })).hasKey, false);
});
