'use strict';
// Video for listening practice: a library of videos per course, each with a
// level, played inside the app and counted as input time.
//
// What is used, and nothing else:
// - YouTube's oEmbed endpoint (title and channel of one video; no key),
// - YouTube's public Atom feeds (latest 15 uploads of a channel or playlist; no key),
// - the YouTube Data API v3 with the learner's own key (channel handles, full
//   upload lists, search, durations),
// - the embedded player for playback.
// No transcript or caption is fetched and no media is downloaded.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWrite } = require('./atomic.cjs');
const { decodeEntities } = require('./sources.cjs');

const fail = (message) => { throw new Error(message); };
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const FEELS = ['easy', 'right', 'hard'];
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/, CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/, PLAYLIST_ID = /^(PL|UU|FL|OL|RD|LL)[A-Za-z0-9_-]{10,60}$/;
const clip = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const thumbnail = (videoId) => `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;

// ── starter channels ──────────────────────────────────────────────────────
// From the Comprehensible Input Wiki's language pages (read 2026-12-03). The
// level is the channel's own or the wiki's description, mapped coarsely to
// CEFR; null where a channel mixes levels or is made for native speakers.
const WIKI = 'Listed on the Comprehensible Input Wiki.';
const STARTERS = {
  levantine: [
    { id: 'hob', name: 'Hob Learning', kind: 'channel', ref: 'UCpaHLnJz5b2YvNsFkTC3K9w', level: 'A1', note: 'Absolute-beginner Levantine with pictures and gestures.' },
    { id: 'aatt', name: 'Arabic All the Time', kind: 'channel', ref: 'UCWlbdVKAcA9kvjp2ag7Rt2w', level: null, note: 'A graded library from beginner to advanced; the level is per video, so set it as you add.' },
    { id: 'maha', name: 'Levantine Arabic with Maha', kind: 'channel', ref: 'UCKPL9gw15mEPAFOhcoBA0FA', level: 'B1', note: 'Intermediate and up; also a podcast.' },
    { id: 'rana', name: 'Arabic With Rana', kind: 'channel', ref: 'UCo65IZihlwP204bleDDuAyA', level: null, note: 'Levantine lessons and stories.' },
    { id: 'cla', name: 'Comprehensible Lebanese Arabic', kind: 'channel', ref: 'UCX-XgyB8SQurLqXiT3b3wNg', level: null, note: 'Lebanese, close to Damascene.' },
    { id: 'simsim', name: 'Hikayat Simsim', kind: 'channel', ref: 'UCKJevA4gcRHxeunEOV9RoCQ', level: null, note: 'Jordanian Sesame Street: made for children, not graded.' },
  ],
  persian: [
    { id: 'sohi', name: 'Persian With Sohi', kind: 'channel', ref: 'UC4S18uu3qM85XqP2ms6oiCA', level: 'A1', note: 'Slow stories for beginners.' },
    { id: 'parisa', name: 'Parisa Persian', kind: 'channel', ref: 'UCxIxY_5ahGBryeMbChPwbnw', level: 'A1', note: 'Beginner comprehensible input.' },
    { id: 'holidays', name: 'Iranian Holidays (PersianPod101)', kind: 'playlist', ref: 'PL4aDVDOklYH6uAfxxOJhJu8ib5UWOZFJ3', level: 'B1', note: 'Intermediate; English text on screen.' },
    { id: 'deep', name: 'Deep Podcast', kind: 'channel', ref: 'UCXpLBBvO1JRm4S1_eBa6Zcw', level: null, note: 'History and politics for native speakers, spoken slowly and clearly.' },
  ],
  hebrew: [
    { id: 'aleph', name: 'Aleph with Beth', kind: 'channel', ref: 'UCkKmeTinUEU27syZPKrzWQQ', level: 'A1', note: 'Biblical Hebrew taught entirely in Hebrew, from zero.' },
    { id: 'biblestories', name: 'Bible Stories in Easy Hebrew', kind: 'playlist', ref: 'PL3eQQpsYNiUqFeyPUpKSgkhsgvuw3uDAK', level: 'A2', note: 'Modern Hebrew, beginner to low intermediate.' },
    { id: 'zeasy', name: 'Hebrew Comprehensible Input', kind: 'channel', ref: 'UCeBfe1UWQIqu-HmyxvFNthg', level: 'B1', note: 'Low intermediate; words explained with gestures and pictures.' },
    { id: 'hop', name: 'Hop Children’s Channel', kind: 'channel', ref: 'UClZXqxeY540_Epab3WDHFGw', level: null, note: 'Israeli children’s television: not graded; slow the player down.' },
  ],
  biblicalHebrew: [
    { id: 'aleph', name: 'Aleph with Beth', kind: 'channel', ref: 'UCkKmeTinUEU27syZPKrzWQQ', level: 'A1', note: 'Biblical Hebrew taught entirely in Hebrew, from zero.' },
  ],
  juhuri: [
    { id: 'stmegi', name: 'STMEGI Juhuri video lessons', kind: 'link', ref: 'https://stmegi.com/juhuri/video-lessons', level: null, note: 'Fifteen lessons on STMEGI’s own site. They open in your browser; note the minutes by hand.' },
  ],
};
/** The starter list for a course's language tag. */
function startersFor(language) {
  const tag = String(language ?? '').toLowerCase(), [primary, ...rest] = tag.split('-');
  let list = [];
  if (['apc', 'ajp'].includes(primary) || (primary === 'ar' && rest.some(part => ['sy', 'lb', 'jo', 'ps'].includes(part)))) list = STARTERS.levantine;
  else if (['fa', 'pes', 'fas', 'per'].includes(primary)) list = STARTERS.persian;
  else if (primary === 'hbo') list = STARTERS.biblicalHebrew;
  else if (['he', 'heb', 'iw'].includes(primary)) list = STARTERS.hebrew;
  else if (primary === 'jdt') list = STARTERS.juhuri;
  return list.map(starter => ({ ...starter, credit: starter.kind === 'link' ? null : WIKI }));
}

// ── links and titles ──────────────────────────────────────────────────────
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'];
/** What a pasted address points at. */
function parseLink(raw) {
  const text = String(raw ?? '').trim();
  if (!text) fail('Paste a video, playlist or channel address.');
  if (VIDEO_ID.test(text)) return { kind: 'video', videoId: text };
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`); } catch { fail('That is not a web address.'); }
  if (!['http:', 'https:'].includes(url.protocol)) fail('Only http and https addresses can be added.');
  const host = url.hostname.toLowerCase(), parts = url.pathname.split('/').filter(Boolean);
  const video = (id) => (VIDEO_ID.test(id ?? '') ? { kind: 'video', videoId: id } : fail('That YouTube address has no video in it.'));
  if (host === 'youtu.be') return video(parts[0]);
  if (YOUTUBE_HOSTS.includes(host)) {
    const list = url.searchParams.get('list');
    if (parts[0] === 'watch') return video(url.searchParams.get('v'));
    if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) return video(parts[1]);
    if (parts[0] === 'playlist') return PLAYLIST_ID.test(list ?? '') ? { kind: 'playlist', playlistId: list } : fail('That playlist address has no playlist in it.');
    if (parts[0] === 'channel') return CHANNEL_ID.test(parts[1] ?? '') ? { kind: 'channel', channelId: parts[1] } : fail('That channel address is not complete.');
    if (parts[0]?.startsWith('@')) return { kind: 'handle', handle: decodeURIComponent(parts[0]).slice(0, 80) };
    if (['c', 'user'].includes(parts[0]) && parts[1]) return { kind: 'handle', handle: `@${decodeURIComponent(parts[1]).slice(0, 80)}` };
    fail('That YouTube address is not a video, playlist or channel.');
  }
  return { kind: 'link', url: url.href.slice(0, 500), host };
}
/** A level a title states about itself ("A2", "for absolute beginners", "upper intermediate"). Coarse on purpose. */
function levelFromTitle(title) {
  const text = String(title ?? '');
  const code = /(?:^|[^A-Za-z0-9])(A0|A1|A2|B1|B2|C1|C2)(?![A-Za-z0-9])/.exec(text)?.[1];
  if (code) return code === 'A0' ? 'A1' : code;
  const lower = text.toLowerCase();
  if (/\b(upper|high)[- ]intermediate\b/.test(lower)) return 'B2';
  if (/\b(pre|low|lower)[- ]intermediate\b/.test(lower)) return 'A2';
  if (/\bintermediate\b/.test(lower)) return 'B1';
  if (/\b(upper|high)[- ]beginners?\b/.test(lower)) return 'A2';
  if (/\b(absolute|super|complete|total|true)?\s*beginners?\b/.test(lower)) return 'A1';
  if (/\badvanced\b/.test(lower)) return 'C1';
  return null;
}
/** ISO 8601 duration ("PT1H2M3S") in seconds. */
function durationSeconds(value) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value ?? ''));
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null;
}
/** A channel or playlist Atom feed: the newest 15 entries. */
function parseFeed(xml) {
  const pick = (block, tag) => { const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(block); return m ? decodeEntities(m[1].trim()) : ''; };
  const head = xml.split('<entry>')[0];
  const videos = [];
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const videoId = pick(match[1], 'yt:videoId');
    if (!VIDEO_ID.test(videoId)) continue;
    const channelId = pick(match[1], 'yt:channelId');
    videos.push({ videoId, title: clip(pick(match[1], 'title'), 200), channel: clip(pick(/<author>([\s\S]*?)<\/author>/.exec(match[1])?.[1] ?? '', 'name'), 120), channelId: CHANNEL_ID.test(channelId) ? channelId : null, published: pick(match[1], 'published') || null });
  }
  return { title: clip(pick(head, 'title'), 160), videos };
}

function createVideoSources({ fetch: fetchLike = globalThis.fetch, signal, key = () => null } = {}) {
  async function request(url, label, { headers = {}, text = false } = {}) {
    let response;
    try { response = await fetchLike(url, { headers: { accept: text ? 'application/atom+xml,application/xml;q=0.9' : 'application/json', ...headers }, redirect: 'follow', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) }); }
    catch (error) { fail(`${label} could not be reached (${error.name === 'TimeoutError' ? 'timed out' : error.message}).`); }
    return response;
  }
  /** Title and channel of one video, from YouTube's public oEmbed endpoint. */
  async function video(videoId) {
    const response = await request(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`, 'YouTube');
    if ([400, 404].includes(response.status)) fail('YouTube has no video at that address.');
    if ([401, 403].includes(response.status)) fail('That video is private or cannot be embedded, so it cannot be played here.');
    if (!response.ok) fail(`YouTube answered with an error (status ${response.status}).`);
    const body = await response.json();
    return { videoId, title: clip(body.title, 200) || 'Untitled video', channel: clip(body.author_name, 120) || null, channelId: null };
  }
  /** The newest 15 videos of a channel or playlist, from its public feed. */
  async function feed({ channelId, playlistId }) {
    const response = await request(`https://www.youtube.com/feeds/videos.xml?${channelId ? `channel_id=${channelId}` : `playlist_id=${playlistId}`}`, 'YouTube', { text: true });
    if (response.status === 404) fail(`YouTube has no public ${channelId ? 'channel' : 'playlist'} at that address.`);
    if (!response.ok) fail(`YouTube answered with an error (status ${response.status}).`);
    return parseFeed(await response.text());
  }
  /** The YouTube Data API, with the learner's key. */
  async function api(resource, params) {
    const saved = key();
    if (!saved) fail('This needs a YouTube Data API key. Add one under “YouTube key” on the Videos page.');
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== ''));
    const response = await request(`https://www.googleapis.com/youtube/v3/${resource}?${query}`, 'The YouTube Data API', { headers: { 'x-goog-api-key': saved } });
    if (response.ok) return response.json();
    let reason = '', detail = '';
    try { const body = await response.json(); reason = body?.error?.errors?.[0]?.reason ?? ''; detail = clip(body?.error?.message, 200); } catch { /* status is enough */ }
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') fail('Your YouTube key has used its daily allowance (a search costs 100 of 10,000 units). It resets at midnight Pacific time; pasted links and starter channels still work.');
    if (['keyInvalid', 'badRequest'].includes(reason) && /key/i.test(detail)) fail('YouTube rejected the saved key. Check it under “YouTube key”.');
    if (response.status === 403) fail(`YouTube refused the request${detail ? `: ${detail}` : ''}. Check that the YouTube Data API v3 is enabled for your key.`);
    if (response.status === 404) fail('YouTube has nothing at that address.');
    fail(`The YouTube Data API answered with an error (status ${response.status}${detail ? `: ${detail}` : ''}).`);
  }
  /** Lengths for up to 50 videos (1 unit). Missing ones stay without a length. */
  async function withDurations(videos) {
    if (!videos.length) return videos;
    const body = await api('videos', { part: 'contentDetails', id: videos.slice(0, 50).map(v => v.videoId).join(','), maxResults: 50 });
    const by = new Map((body.items ?? []).map(item => [item.id, durationSeconds(item.contentDetails?.duration)]));
    return videos.map(v => ({ ...v, duration: by.get(v.videoId) ?? null }));
  }
  const fromSnippet = (videoId, snippet) => ({ videoId, title: clip(decodeEntities(snippet?.title ?? ''), 200) || 'Untitled video', channel: clip(snippet?.videoOwnerChannelTitle ?? snippet?.channelTitle, 120) || null, channelId: CHANNEL_ID.test(snippet?.videoOwnerChannelId ?? snippet?.channelId ?? '') ? (snippet.videoOwnerChannelId ?? snippet.channelId) : null, published: snippet?.publishedAt ?? null });
  async function playlist(playlistId, title) {
    const body = await api('playlistItems', { part: 'snippet', playlistId, maxResults: 50 });
    const videos = (body.items ?? []).filter(item => VIDEO_ID.test(item.snippet?.resourceId?.videoId ?? '') && !['Private video', 'Deleted video'].includes(item.snippet.title)).map(item => fromSnippet(item.snippet.resourceId.videoId, item.snippet));
    return { title: title ?? '', videos: await withDurations(videos), more: !!body.nextPageToken };
  }
  async function channel({ channelId, handle }) {
    const body = await api('channels', { part: 'snippet,contentDetails', ...(channelId ? { id: channelId } : { forHandle: handle }) });
    const found = body.items?.[0] ?? fail('YouTube has no channel at that address.');
    const uploads = found.contentDetails?.relatedPlaylists?.uploads ?? fail('That channel has no public uploads.');
    return playlist(uploads, clip(found.snippet?.title, 160));
  }
  async function search(query, language) {
    const body = await api('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', safeSearch: 'moderate', maxResults: 25, q: query, relevanceLanguage: language || undefined });
    const videos = (body.items ?? []).filter(item => VIDEO_ID.test(item.id?.videoId ?? '')).map(item => fromSnippet(item.id.videoId, item.snippet));
    return { title: `Search: ${clip(query, 80)}`, videos: await withDurations(videos) };
  }
  return { video, feed, playlist, channel, search };
}

function createVideos({ ctx, store, change, register, domain }) {
  const secretsFile = path.join(ctx.dataDirectory, 'video-secrets.json');
  function savedKey() {
    try { const value = JSON.parse(fs.readFileSync(secretsFile, 'utf8')); return typeof value?.youtube === 'string' && value.youtube ? value.youtube : null; }
    catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`Could not read the saved YouTube key: ${error.message}`); }
  }
  const fetchers = createVideoSources({ signal: ctx.signal, key: savedKey, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  const index = (state) => state.videos ?? {};
  const course = (state, id) => domain.course(state, id);
  const record = (state, id) => (typeof id === 'string' && Object.hasOwn(index(state), id) ? index(state)[id] : fail('That video is no longer in the library.'));
  const level = (value) => (value === null || value === undefined || value === '' ? null : LEVELS.includes(value) ? value : fail('Choose a level from A1 to C2.'));

  /** How a video sits against the learner's level: -1 easier, 0 right, 1 harder, null unknown. */
  function fit(video, courseLevel) {
    if (!video.level || !courseLevel) return null;
    return Math.sign(LEVELS.indexOf(video.level) - LEVELS.indexOf(courseLevel));
  }
  function library(courseId) {
    const state = store.get(), c = course(state, courseId);
    // At the learner's level first, then easier, then unlabelled, then harder; unwatched before watched.
    const rank = (v) => { const f = fit(v, c.level ?? null); return f === 0 ? 0 : f === -1 ? 1 : f === null ? 2 : 3; };
    const videos = Object.values(index(state)).filter(v => v.courseId === c.id).map(v => ({ ...v, fit: fit(v, c.level ?? null) }))
      .sort((a, b) => !!a.finishedAt - !!b.finishedAt || rank(a) - rank(b) || b.addedAt - a.addedAt);
    return {
      courseId: c.id, title: c.title, language: c.language || null, level: c.level ?? null, levels: LEVELS, hasKey: !!savedKey(), starters: startersFor(c.language),
      videos, seconds: videos.reduce((sum, v) => sum + (v.seconds || 0), 0), watched: videos.filter(v => v.finishedAt).length,
    };
  }
  function totals(state, courseId) {
    const list = Object.values(index(state)).filter(v => v.courseId === courseId);
    return { videos: list.length, watched: list.filter(v => v.finishedAt).length, videoSeconds: list.reduce((sum, v) => sum + (v.seconds || 0), 0) };
  }
  /** Mark which found videos are already in the course and give each a level guess. */
  function found(state, courseId, result, fallbackLevel = null) {
    const have = new Set(Object.values(index(state)).filter(v => v.courseId === courseId && v.videoId).map(v => v.videoId));
    return { ...result, videos: result.videos.map(v => { const stated = levelFromTitle(v.title); return { ...v, thumbnail: thumbnail(v.videoId), level: stated ?? fallbackLevel, levelSource: stated ? 'title' : fallbackLevel ? 'channel' : null, have: have.has(v.videoId) }; }) };
  }
  async function resolve(target) {
    if (target.kind === 'video') return { kind: 'video', title: '', videos: [await fetchers.video(target.videoId)] };
    if (target.kind === 'handle') {
      if (!savedKey()) fail(`Opening a channel by its @name needs a YouTube key. Without one, paste a video or playlist address from that channel, or its “/channel/UC…” address.`);
      return { kind: 'channel', ...(await fetchers.channel({ handle: target.handle })) };
    }
    if (target.kind === 'channel') return savedKey() ? { kind: 'channel', ...(await fetchers.channel({ channelId: target.channelId })) } : { kind: 'channel', ...(await fetchers.feed({ channelId: target.channelId })), latestOnly: true };
    if (target.kind === 'playlist') return savedKey() ? { kind: 'playlist', ...(await fetchers.playlist(target.playlistId)) } : { kind: 'playlist', ...(await fetchers.feed({ playlistId: target.playlistId })), latestOnly: true };
    fail('Unknown kind of address.');
  }

  register('video-library', input => library(input.courseId));
  /** Look at a pasted address without adding anything. */
  register('video-preview', async input => {
    const state = store.get(), c = course(state, input.courseId), target = parseLink(input.url);
    if (target.kind === 'link') return { kind: 'link', link: { url: target.url, title: target.host } };
    return found(state, c.id, await resolve(target));
  });
  register('video-starter', async input => {
    const state = store.get(), c = course(state, input.courseId);
    const starter = startersFor(c.language).find(s => s.id === input.starterId) ?? fail('That starter channel is not offered for this course.');
    if (starter.kind === 'link') return { kind: 'link', link: { url: starter.ref, title: starter.name } };
    const result = await resolve(starter.kind === 'channel' ? { kind: 'channel', channelId: starter.ref } : { kind: 'playlist', playlistId: starter.ref });
    return found(state, c.id, { ...result, title: result.title || starter.name }, starter.level);
  });
  register('video-search', async input => {
    const state = store.get(), c = course(state, input.courseId);
    const query = String(input.query ?? '').trim();
    if (!query) fail('Type what to search for.');
    if (query.length > 120) fail('That search is too long.');
    return found(state, c.id, await fetchers.search(query, String(c.language ?? '').split('-')[0]));
  });
  register('video-add', input => {
    const c = course(store.get(), input.courseId);
    const list = Array.isArray(input.videos) && input.videos.length ? input.videos.slice(0, 60) : fail('Choose at least one video.');
    const unitId = input.unitId ? domain.locateUnit(store.get(), input.unitId).unit.id : null;
    const now = Date.now(); let added = 0, last = null;
    change(s => {
      s.videos ??= {};
      const existing = Object.values(s.videos).filter(v => v.courseId === c.id);
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') fail('Invalid video.');
        const base = { courseId: c.id, unitId, level: level(raw.level), levelSource: raw.level ? (['title', 'channel'].includes(raw.levelSource) ? raw.levelSource : 'you') : null, notes: '', feel: null, addedAt: now + added, openedAt: null, finishedAt: null, seconds: 0, position: 0 };
        let video;
        if (raw.videoId !== undefined) {
          if (!VIDEO_ID.test(String(raw.videoId))) fail('Invalid video.');
          const same = existing.find(v => v.videoId === raw.videoId);
          if (same) { last = same.id; continue; }
          video = { ...base, provider: 'youtube', videoId: raw.videoId, url: `https://www.youtube.com/watch?v=${raw.videoId}`, title: clip(raw.title, 200) || 'Untitled video', channel: raw.channel ? clip(raw.channel, 120) : null, channelId: CHANNEL_ID.test(String(raw.channelId ?? '')) ? raw.channelId : null, duration: Number.isFinite(raw.duration) && raw.duration > 0 ? Math.round(raw.duration) : null };
        } else {
          const target = parseLink(raw.url);
          if (target.kind !== 'link') fail('Add YouTube videos by their video address.');
          const same = existing.find(v => v.url === target.url);
          if (same) { last = same.id; continue; }
          video = { ...base, provider: 'link', videoId: null, url: target.url, title: clip(raw.title, 200) || target.host, channel: target.host, channelId: null, duration: null };
        }
        const id = `vd_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        s.videos[id] = { id, ...video }; existing.push(s.videos[id]); added++; last = id;
      }
    });
    return { added, videoId: last, library: library(c.id) };
  });
  register('video-open', input => {
    const v = record(store.get(), input.videoId);
    if (!v.openedAt) change(s => { s.videos[v.id].openedAt = Date.now(); });
    const state = store.get(), c = course(state, v.courseId);
    return { video: { ...state.videos[v.id], fit: fit(state.videos[v.id], c.level ?? null) }, level: c.level ?? null, levels: LEVELS };
  });
  /** Time watched since the last report, where playback stands, and whether it is finished. */
  register('video-progress', input => {
    const v = record(store.get(), input.videoId);
    const seconds = Number.isFinite(input.seconds) ? Math.min(Math.max(Math.round(input.seconds), 0), 4 * 3600) : 0;
    change(s => {
      const m = s.videos[v.id];
      m.seconds = (m.seconds || 0) + seconds;
      if (Number.isFinite(input.position) && input.position >= 0) m.position = Math.round(input.position);
      if (Number.isFinite(input.duration) && input.duration > 0) m.duration = Math.round(input.duration);
      if (input.finished === true) { m.finishedAt = Date.now(); m.position = 0; } else if (input.finished === false) m.finishedAt = null;
    });
    return store.get().videos[v.id];
  });
  /** "Too easy / right / too hard" places the video against the learner's own level. */
  register('video-feel', input => {
    const v = record(store.get(), input.videoId), c = course(store.get(), v.courseId);
    if (!FEELS.includes(input.feel)) fail('Choose too easy, right level or too hard.');
    if (!c.level) fail('Set your own level for this course first (the Level menu on the Reading page); the video is then placed against it.');
    const at = LEVELS.indexOf(c.level), placed = LEVELS[Math.min(Math.max(at + (input.feel === 'easy' ? -1 : input.feel === 'hard' ? 1 : 0), 0), LEVELS.length - 1)];
    change(s => { const m = s.videos[v.id]; m.feel = input.feel; m.level = placed; m.levelSource = 'you'; });
    return { ...store.get().videos[v.id], fit: fit(store.get().videos[v.id], c.level) };
  });
  register('video-update', input => {
    const v = record(store.get(), input.videoId);
    const patch = {};
    if (Object.hasOwn(input, 'level')) { patch.level = level(input.level); patch.levelSource = patch.level ? 'you' : null; }
    if (Object.hasOwn(input, 'notes')) { if (typeof input.notes !== 'string' || input.notes.length > 4000) fail('Notes can hold at most 4000 characters.'); patch.notes = input.notes; }
    if (Object.hasOwn(input, 'title')) { const title = clip(input.title, 200); if (!title) fail('A title is required.'); patch.title = title; }
    change(s => { Object.assign(s.videos[v.id], patch); });
    const state = store.get();
    return { ...state.videos[v.id], fit: fit(state.videos[v.id], course(state, v.courseId).level ?? null) };
  });
  register('video-delete', input => {
    const v = record(store.get(), input.videoId);
    change(s => { delete s.videos[v.id]; });
    return library(v.courseId);
  });
  register('video-save-key', input => {
    const key = typeof input.key === 'string' ? input.key.trim() : fail('That does not look like an API key.');
    if (key.length > 200 || /\s/.test(key) || (key && !/^[A-Za-z0-9_-]{20,}$/.test(key))) fail('That does not look like a YouTube Data API key.');
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    atomicWrite(secretsFile, JSON.stringify(key ? { youtube: key } : {})); // owner-only by construction
    return library(input.courseId);
  });

  return {
    totals,
    /** A deleted course takes its videos with it. */
    removeCourse(courseId) { return { apply(s) { for (const v of Object.values(s.videos ?? {})) if (v.courseId === courseId) delete s.videos[v.id]; } }; },
  };
}

module.exports = { createVideos, createVideoSources, parseLink, parseFeed, levelFromTitle, durationSeconds, startersFor, LEVELS };
