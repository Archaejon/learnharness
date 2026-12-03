// Video for listening practice: the Videos tab of a course's reading page and
// the player. Videos play in YouTube's own embedded player; nothing is
// downloaded and no captions are fetched. Time is counted only while the
// player reports that it is playing.
import { el, lifetime, message } from './ui.js';

const PLAYER_ORIGIN = 'https://www.youtube-nocookie.com';
const minutes = seconds => (seconds >= 60 ? `${Math.round(seconds / 60)} min` : seconds > 0 ? '<1 min' : '0 min');
const length = seconds => { if (!seconds) return ''; const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = Math.floor(seconds % 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };
const FIT = { '-1': ['Easier than your level', 'cr-muted'], 0: ['Right level', 'cr-right'], 1: ['Above your level', 'cr-partial'] };
const LEVEL_SOURCE = { title: 'from the title', channel: 'the channel’s stated level', you: 'set by you' };

function levelSelect(levels, value, label) {
  const select = el('select', 'cr-input'); select.setAttribute('aria-label', label);
  select.append(Object.assign(el('option', '', 'No level'), { value: '' }));
  for (const code of levels) { const option = Object.assign(el('option', '', code), { value: code }); if (code === value) option.selected = true; select.append(option); }
  return select;
}

/** The Videos tab. `draw` fills the page below the shared heading; `load` fetches the library. */
export function createVideoPane({ ctx, kit, course, unit = null, signal: s, onChanged }) {
  let library = null, redraw = () => {};
  const apply = value => { library = value; redraw(); onChanged?.(); };
  const load = async () => { library = await ctx.call('video-library', { courseId: course.id }); redraw(); };
  const play = id => openPlayer({ ctx, kit, course, videoId: id, signal: s, onChanged: () => { void load().catch(() => {}); onChanged?.(); } });

  /** A pick-list of found videos inside a dialog. */
  function results(body, ds) {
    const box = el('div', 'cr-input-results cr-video-results'); body.append(box);
    const levelRow = el('label', 'cr-input-level cr-video-pick-level'); levelRow.append(el('span', 'cr-muted', 'Level for the ones I add'));
    const level = levelSelect(library.levels, null, 'Level for the videos you add'); level.firstChild.textContent = 'As stated';
    levelRow.append(level); levelRow.hidden = true; body.append(levelRow);
    let found = [], link = null, linkTitle = null;
    return {
      busy(text) { box.replaceChildren(el('p', 'cr-muted', text)); found = []; link = null; levelRow.hidden = true; },
      show(answer) {
        box.replaceChildren(); found = []; link = null;
        if (answer.kind === 'link') {
          link = answer.link; levelRow.hidden = false;
          box.append(el('p', 'cr-muted', 'This is not a YouTube address, so it cannot play here. It is kept as a link that opens in your browser, and you note the minutes yourself.'));
          linkTitle = kit.field(box, 'Title', link.title);
          return;
        }
        found = answer.videos; levelRow.hidden = !found.length;
        if (!found.length) { box.append(el('p', 'cr-muted', 'No videos found there.')); return; }
        if (found.length > 1) box.append(el('p', 'cr-muted', `${answer.title ? `${answer.title}: ` : ''}${found.length} videos${answer.latestOnly ? ' (YouTube’s public feed lists 15; a YouTube key shows up to 50 with their lengths)' : answer.more ? ' (the first 50)' : ''}. Tick the ones to add.`));
        found.forEach((video, i) => {
          const row = el('label', 'cr-input-pick cr-video-pick'), check = el('input'); check.type = 'checkbox'; check.dataset.index = String(i);
          check.checked = found.length === 1 && !video.have; check.disabled = video.have;
          const image = Object.assign(el('img', 'cr-video-thumb cr-video-thumb-small'), { src: video.thumbnail, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
          const text = el('span', 'cr-input-pick-text'); text.append(Object.assign(el('span', 'cr-video-pick-title', video.title), { dir: 'auto' }));
          text.append(el('span', 'cr-muted', [video.channel, length(video.duration), video.level ? `${video.level} (${LEVEL_SOURCE[video.levelSource] ?? 'stated'})` : null, video.have ? 'already in your library' : null].filter(Boolean).join(' · ')));
          row.append(check, image, text); box.append(row);
        });
        void ds;
      },
      /** What to send to `video-add`, or null when nothing is chosen. */
      chosen() {
        const override = level.value || null;
        if (link) return [{ url: link.url, title: linkTitle?.value || link.title, level: override }];
        const picked = [...box.querySelectorAll('input[type=checkbox]')].filter(check => check.checked && !check.disabled).map(check => found[Number(check.dataset.index)]);
        return picked.length ? picked.map(v => ({ videoId: v.videoId, title: v.title, channel: v.channel, channelId: v.channelId, duration: v.duration ?? null, level: override ?? v.level ?? null, levelSource: override ? 'you' : v.levelSource })) : null;
      },
    };
  }
  const addChosen = async (list, close) => {
    const videos = list.chosen();
    if (!videos) throw new Error('Look something up first, then tick at least one video.');
    const saved = await ctx.call('video-add', { courseId: course.id, unitId: unit?.id ?? null, videos });
    apply(saved.library); close();
    if (videos.length === 1 && saved.videoId) play(saved.videoId);
  };

  function addDialog() {
    kit.dialog('Add a video, playlist or channel', s, ({ root: body, actions, signal: ds, run, close }) => {
      body.append(el('p', 'cr-muted', library.hasKey
        ? 'Paste a YouTube video, playlist or channel address. Any other video address is kept as a link that opens in your browser.'
        : 'Paste a YouTube video or playlist address, or a channel’s “/channel/UC…” address. Channel @names and search need a YouTube key. Any other video address is kept as a link that opens in your browser.'));
      const url = kit.field(body, 'Address', '', 'url'); url.placeholder = 'https://www.youtube.com/watch?v=…'; url.setAttribute('data-plugin-initial-focus', '');
      const list = results(body, ds);
      let looked = '';
      const look = run(async () => { list.busy('Looking it up…'); looked = ''; try { list.show(await ctx.call('video-preview', { courseId: course.id, url: url.value })); looked = url.value; } catch (cause) { list.busy(''); throw cause; } });
      kit.button(actions, 'Look up', look, ds);
      kit.button(actions, 'Add', run(async () => { if (looked !== url.value || !list.chosen()) await look(); if (looked === url.value) await addChosen(list, close); }), ds, { variant: 'default' });
    });
  }
  function startersDialog() {
    kit.dialog('Starter channels', s, ({ root: body, actions, signal: ds, run, close }) => {
      body.append(el('p', 'cr-muted', 'Channels made for learners of this language, with the level they state for themselves. The level is per channel, so correct it per video after watching.'));
      const menu = el('div', 'cr-video-starters'); body.append(menu);
      const list = results(body, ds);
      for (const starter of library.starters) {
        const row = el('div', 'cr-video-starter'); menu.append(row);
        const text = el('div', 'cr-input-pick-text'); row.append(text);
        text.append(el('span', 'cr-video-pick-title', `${starter.name}${starter.level ? ` · ${starter.level}` : ''}`), el('span', 'cr-muted', [starter.note, starter.credit].filter(Boolean).join(' ')));
        kit.button(row, starter.kind === 'link' ? 'Add link' : 'Show videos', run(async () => {
          list.busy(`Fetching ${starter.name}…`);
          try { list.show(await ctx.call('video-starter', { courseId: course.id, starterId: starter.id })); menu.hidden = true; back.hidden = false; } catch (cause) { list.busy(''); throw cause; }
        }), ds);
      }
      // One channel's videos take the whole dialog; this brings the list of channels back.
      const back = el('button', 'cr-reader-reveal cr-video-back', '← All starter channels'); back.type = 'button'; back.hidden = true;
      back.addEventListener('click', () => { menu.hidden = false; back.hidden = true; list.busy(''); }, { signal: ds });
      menu.after(back);
      kit.button(actions, 'Add', run(() => addChosen(list, close)), ds, { variant: 'default' });
    });
  }
  function searchDialog() {
    kit.dialog('Search YouTube', s, ({ root: body, actions, signal: ds, run, close }) => {
      body.append(el('p', 'cr-muted', 'Searches with your key, preferring this course’s language. Each search uses 100 of the key’s 10,000 daily units. Titles that state a level (“A2”, “for beginners”) are labelled.'));
      const query = kit.field(body, 'Search for', ''); query.dir = 'auto'; query.setAttribute('data-plugin-initial-focus', '');
      const list = results(body, ds);
      const search = run(async () => { list.busy('Searching…'); try { list.show(await ctx.call('video-search', { courseId: course.id, query: query.value })); } catch (cause) { list.busy(''); throw cause; } });
      query.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }, { signal: ds });
      kit.button(actions, 'Search', search, ds);
      kit.button(actions, 'Add', run(() => addChosen(list, close)), ds, { variant: 'default' });
    });
  }
  function keyDialog() {
    kit.dialog('YouTube key', s, ({ root: body, actions, signal: ds, run, close }) => {
      body.append(el('p', 'cr-muted', 'Optional. Pasted videos, playlists and the starter channels work without a key. A key adds search, channel @names, the latest 50 uploads instead of 15, and video lengths.'));
      body.append(el('p', 'cr-muted', 'To get one: in Google Cloud Console create a project, enable “YouTube Data API v3”, then create an API key under Credentials. It is free; the daily allowance is 10,000 units. The key is stored on this computer only and is sent only to Google.'));
      const key = kit.field(body, library.hasKey ? 'API key (one is saved; paste a new one to replace it)' : 'API key', '', 'password'); key.autocomplete = 'off';
      const save = value => run(async () => { apply(await ctx.call('video-save-key', { courseId: course.id, key: value() })); close(); });
      if (library.hasKey) kit.button(actions, 'Remove key', save(() => ''), ds);
      kit.button(actions, 'Save key', save(() => { if (!key.value.trim()) throw new Error('Paste the key first.'); return key.value; }), ds, { variant: 'default' });
    });
  }

  function draw(root, rs, guarded, error) {
    root.append(el('p', 'cr-muted', 'Videos you can mostly follow. Watch for meaning; slow the player down before you reach for subtitles. After watching, say how it felt and the video is placed against your level.'));
    const add = el('div', 'cr-actions cr-input-add'); root.append(add);
    kit.button(add, 'Add a video or channel', () => addDialog(), rs, { variant: 'default' });
    if (library.starters.length) kit.button(add, 'Starter channels', () => startersDialog(), rs);
    if (library.hasKey) kit.button(add, 'Search YouTube', () => searchDialog(), rs);
    kit.button(add, library.hasKey ? 'YouTube key (saved)' : 'YouTube key', () => keyDialog(), rs, { variant: 'ghost' });
    root.append(error);
    const shown = unit ? library.videos.filter(v => !v.unitId || v.unitId === unit.id) : library.videos;
    if (!shown.length) root.append(el('p', 'cr-muted cr-input-empty', library.starters.length ? 'No videos yet. “Starter channels” lists channels made for learners of this language.' : 'No videos yet. Paste the address of a video you can mostly follow.'));
    const list = el('div', 'cr-input-list'); root.append(list);
    for (const video of shown) {
      const row = el('div', `cr-input-row cr-video-row${video.finishedAt ? ' cr-input-read' : ''}`); list.append(row);
      const main = el('button', 'cr-input-open cr-video-open'); main.type = 'button'; row.append(main);
      if (video.videoId) main.append(Object.assign(el('img', 'cr-video-thumb'), { src: `https://i.ytimg.com/vi/${video.videoId}/mqdefault.jpg`, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' }));
      else main.append(el('span', 'cr-video-thumb cr-video-thumb-link', '↗'));
      const text = el('span', 'cr-video-text'); main.append(text);
      text.append(Object.assign(el('span', 'cr-input-title', video.title), { dir: 'auto' }));
      const detail = el('span', 'cr-muted cr-input-detail'); text.append(detail);
      if (video.channel) detail.append(el('span', '', video.channel));
      if (video.duration) detail.append(el('span', '', length(video.duration)));
      if (video.level) detail.append(el('span', FIT[video.fit]?.[1] ?? '', `${video.level}${FIT[video.fit] ? ` · ${FIT[video.fit][0]}` : ''}`)); else detail.append(el('span', '', 'No level yet'));
      if (video.seconds) detail.append(el('span', '', `${minutes(video.seconds)} watched`));
      if (video.finishedAt) detail.append(el('span', 'cr-right', 'Watched'));
      else if (video.position > 5) detail.append(el('span', '', `at ${length(video.position)}`));
      main.addEventListener('click', () => play(video.id), { signal: rs });
      kit.button(row, 'Delete', guarded(async () => apply(await ctx.call('video-delete', { videoId: video.id }))), rs, { variant: 'ghost' });
    }
  }
  return { load, draw, library: () => library, onRedraw(fn) { redraw = fn; } };
}

/** One video. YouTube plays in its own embedded player; any other address opens in the browser. */
export function openPlayer({ ctx, kit, course, videoId, signal, onChanged }) {
  let handle;
  handle = ctx.ui.openSurface({ title: 'Watching', background: 'opaque', content: (container, hostSignal) => {
    const scope = lifetime(signal, hostSignal, ctx.signal), s = scope.signal;
    const root = el('div', 'cr-root cr-watch'); container.append(root);
    const trouble = Object.assign(el('p', 'cr-error'), { role: 'alert' });
    const safe = action => async (...args) => { trouble.textContent = ''; try { await action(...args); } catch (cause) { if (!s.aborted) trouble.textContent = message(cause); } };
    // Time counts only while the player says it is playing.
    let playingSince = 0, counted = 0, position = 0, duration = 0, connected = false, loaded = false, flush = () => {};
    const stop = () => { if (playingSince) { counted += Date.now() - playingSince; playingSince = 0; } };
    const report = async (extra = {}) => {
      if (!loaded) return null;
      const wasPlaying = !!playingSince; stop(); const seconds = Math.round(counted / 1000); counted = 0; if (wasPlaying) playingSince = Date.now();
      if (seconds < 2 && !Object.keys(extra).length && !position) return null;
      try { const saved = await ctx.call('video-progress', { videoId, seconds, ...(connected ? { position, ...(duration ? { duration } : {}) } : {}), ...extra }); onChanged?.(); return saved; } catch { return null; /* time is a convenience */ }
    };

    function draw({ video, level: courseLevel, levels }) {
      loaded = true;
      root.replaceChildren();
      root.append(el('p', 'cr-muted', [course.title, video.channel].filter(Boolean).join(' · ')), Object.assign(el('h2', 'cr-quiz-title', video.title), { dir: 'auto' }));
      const status = el('p', 'cr-muted cr-watch-status');
      const showStatus = () => { const live = video.seconds + Math.round((counted + (playingSince ? Date.now() - playingSince : 0)) / 1000); status.textContent = [`${minutes(live)} watched`, video.level ? `Level ${video.level}${FIT[video.fit] ? ` · ${FIT[video.fit][0]}` : ''}` : 'No level yet', video.finishedAt ? 'Watched ✓' : null].filter(Boolean).join(' · '); };
      const controls = el('div', 'cr-actions cr-watch-controls');

      if (video.provider === 'youtube') {
        const wrap = el('div', 'cr-watch-frame'); root.append(wrap);
        const frame = el('iframe'); frame.title = video.title;
        frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; frame.allowFullscreen = true; frame.referrerPolicy = 'strict-origin-when-cross-origin';
        const params = new URLSearchParams({ enablejsapi: '1', playsinline: '1', rel: '0', origin: location.origin });
        if (!video.finishedAt && video.position > 5) params.set('start', String(video.position));
        frame.src = `${PLAYER_ORIGIN}/embed/${encodeURIComponent(video.videoId)}?${params}`;
        wrap.append(frame);
        // The embedded player's own message channel: state and time in, speed and seek out.
        const send = payload => { try { frame.contentWindow?.postMessage(JSON.stringify({ id: 'lh-watch', channel: 'widget', ...payload }), PLAYER_ORIGIN); } catch { /* the frame is gone */ } };
        const command = (func, ...args) => send({ event: 'command', func, args });
        let finishing = false;
        const setState = state => {
          if (state === 1) { if (!playingSince) playingSince = Date.now(); } else stop();
          if (state === 0 && !finishing && !video.finishedAt) { finishing = true; void report({ finished: true }).then(saved => { if (saved) { video.finishedAt = saved.finishedAt; video.seconds = saved.seconds; done.update({ label: 'Watched ✓ (mark as unwatched)' }); } finishing = false; showStatus(); }); }
          showStatus();
        };
        window.addEventListener('message', event => {
          if (event.origin !== PLAYER_ORIGIN || event.source !== frame.contentWindow) return;
          let data; try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
          if (!data || typeof data !== 'object') return;
          if (!connected) { connected = true; controls.hidden = false; manual.hidden = true; command('addEventListener', 'onStateChange'); }
          const info = data.info;
          if (data.event === 'onStateChange' && Number.isInteger(info)) setState(info);
          else if (info && typeof info === 'object') {
            if (Number.isFinite(info.currentTime)) position = info.currentTime;
            if (Number.isFinite(info.duration) && info.duration > 0) duration = info.duration;
            if (Number.isInteger(info.playerState)) setState(info.playerState);
          }
        }, { signal: s });
        let tries = 0;
        const hello = setInterval(() => { if (connected || ++tries > 40) clearInterval(hello); else send({ event: 'listening' }); }, 500);
        frame.addEventListener('load', () => send({ event: 'listening' }), { signal: s });
        const beat = setInterval(() => { showStatus(); }, 15000), save = setInterval(() => { if (playingSince) void report().then(saved => { if (saved) video.seconds = saved.seconds; }); }, 60000);
        s.addEventListener('abort', () => { clearInterval(hello); clearInterval(beat); clearInterval(save); }, { once: true });
        controls.append(el('span', 'cr-muted', 'Speed'));
        for (const rate of [0.5, 0.75, 1]) kit.button(controls, `${rate}×`, () => command('setPlaybackRate', rate), s, { variant: 'ghost' });
        kit.button(controls, 'Back 10 s', () => command('seekTo', Math.max(0, position - 10), true), s, { variant: 'ghost' });
        controls.hidden = true;
      } else {
        const open = el('p'); root.append(open);
        open.append(Object.assign(el('a', 'cr-link', 'Open the video in your browser'), { href: video.url, target: '_blank', rel: 'noreferrer noopener' }), el('span', 'cr-muted', ' — it cannot play inside the app. Note the minutes below when you are done.'));
      }
      root.append(status, controls);

      // Minutes by hand: for links, and if the player never reports back.
      const manual = el('div', 'cr-actions cr-watch-manual'); root.append(manual);
      const spent = el('input', 'cr-input'); spent.type = 'number'; spent.min = '1'; spent.max = '240'; spent.placeholder = 'min'; spent.setAttribute('aria-label', 'Minutes watched');
      manual.append(el('span', 'cr-muted', 'Minutes watched'), spent);
      kit.button(manual, 'Add', safe(async () => {
        const value = Number(spent.value); if (!(value >= 1 && value <= 240)) throw new Error('Give the minutes as a number from 1 to 240.');
        const saved = await ctx.call('video-progress', { videoId, seconds: Math.round(value * 60) }); video.seconds = saved.seconds; spent.value = ''; showStatus(); onChanged?.();
      }), s);

      root.append(el('h3', 'cr-subheading', 'How was it?'));
      const feel = el('div', 'cr-actions cr-watch-feel'); root.append(feel);
      const placed = updated => { Object.assign(video, updated); level.value = video.level ?? ''; showStatus(); onChanged?.(); };
      for (const [code, label] of [['easy', 'Too easy'], ['right', 'Right level'], ['hard', 'Too hard']]) kit.button(feel, label, safe(async () => placed(await ctx.call('video-feel', { videoId, feel: code }))), s);
      const levelLabel = el('label', 'cr-input-level'); levelLabel.append(el('span', 'cr-muted', 'or set its level'));
      const level = levelSelect(levels, video.level, 'Level of this video');
      level.addEventListener('change', safe(async () => placed(await ctx.call('video-update', { videoId, level: level.value || null }))), { signal: s });
      levelLabel.append(level); feel.append(levelLabel);
      if (!courseLevel) root.append(el('p', 'cr-due', 'Your own level for this course is not set, so “too easy / right / too hard” cannot place the video yet. Set it with the Level menu on the Reading page.'));

      const notes = kit.field(root, 'Notes (what it was about, phrases you caught)', video.notes ?? '', 'textarea'); notes.rows = 4; notes.dir = 'auto';
      let savedNotes = video.notes ?? '';
      const saveNotes = async () => { if (notes.value === savedNotes) return; const value = notes.value; try { await ctx.call('video-update', { videoId, notes: value }); savedNotes = value; } catch (cause) { if (!s.aborted) trouble.textContent = message(cause); } };
      notes.addEventListener('blur', () => { void saveNotes(); }, { signal: s });
      flush = saveNotes;

      root.append(trouble);
      const foot = el('div', 'cr-actions'); root.append(foot);
      const done = kit.button(foot, video.finishedAt ? 'Watched ✓ (mark as unwatched)' : 'I have watched this', async () => {
        const finished = !video.finishedAt, saved = await report({ finished });
        if (saved) { video.finishedAt = saved.finishedAt; video.seconds = saved.seconds; }
        done.update({ label: video.finishedAt ? 'Watched ✓ (mark as unwatched)' : 'I have watched this' }); showStatus();
      }, s, { variant: 'default' });
      kit.button(foot, 'Keep a word', () => kit.dialog('Keep a word for review', s, ({ root: body, actions, signal: ds, run, close }) => {
        const language = course.language || '';
        const term = kit.field(body, 'Word or phrase you heard', ''); term.dir = 'auto'; term.setAttribute('data-plugin-initial-focus', '');
        const reading = kit.field(body, 'Pronunciation (optional)', '');
        const meaning = kit.field(body, 'Meaning', '');
        kit.button(actions, 'Add to review', run(async () => {
          if (!term.value.trim() || !meaning.value.trim()) throw new Error('Give the word and its meaning.');
          await ctx.call('add-item', { courseId: course.id, item: { kind: 'vocab', prompt: meaning.value.trim(), answer: term.value.trim(), fields: { term: term.value.trim(), meaning: meaning.value.trim(), ...(reading.value.trim() ? { reading: reading.value.trim() } : {}), note: `Heard in “${video.title}”`.slice(0, 280), ...(language ? { language } : {}) } } });
          onChanged?.(); close();
        }), ds, { variant: 'default' });
      }), s);
      if (video.provider === 'youtube') foot.append(Object.assign(el('a', 'cr-link', 'Open on YouTube'), { href: video.url, target: '_blank', rel: 'noreferrer noopener' }));
      showStatus();
    }

    ctx.call('video-open', { videoId }).then(value => { if (!s.aborted) draw(value); }).catch(cause => { if (!s.aborted) root.replaceChildren(Object.assign(el('p', 'cr-error', message(cause)), { role: 'alert' })); });
    return () => { void flush(); void report(); scope.abort(); root.remove(); };
  } }, { signal });
  return handle;
}
