// Playing speech in the app window: provider audio from the backend (cached on
// disk there, and here for the session), or the browser's built-in voices.
import { el, message } from './ui.js';

const speaker = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3l4-3.5v12l-4-3.5H4z"/><path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>';

export function createSpeech(ctx, getSettings) {
  const clips = new Map(); // "language\ntext" → object URL
  let current = null;
  const stop = () => {
    if (current) { current.pause(); current = null; }
    try { globalThis.speechSynthesis?.cancel(); } catch { /* not available */ }
  };
  ctx.cleanup?.(() => { stop(); for (const url of clips.values()) URL.revokeObjectURL(url); clips.clear(); });
  const settings = () => getSettings()?.tts ?? { provider: 'off' };
  const enabled = () => settings().provider !== 'off';
  // Mounted lesson blocks redraw when speech is switched on or off (or first loads).
  const watchers = new Set();
  let lastProvider = settings().provider;
  const subscribe = fn => { watchers.add(fn); return () => watchers.delete(fn); };
  const settingsChanged = () => {
    const provider = settings().provider;
    if (provider === lastProvider) return;
    lastProvider = provider;
    for (const fn of [...watchers]) { try { fn(); } catch { /* one block must not break the others */ } }
  };

  function browserSpeak(text, language) {
    const synth = globalThis.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') throw new Error('This window has no built-in voices. Choose a speech provider in Courses settings.');
    const base = String(language || '').toLowerCase().split('-')[0];
    const voices = synth.getVoices();
    const voice = voices.find(v => v.lang.toLowerCase() === String(language).toLowerCase()) ?? voices.find(v => v.lang.toLowerCase().split('-')[0] === base);
    if (language && !voice) throw new Error(`No built-in voice for ${language} is installed. Choose a speech provider in Courses settings.`);
    return new Promise((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) utterance.voice = voice;
      if (language) utterance.lang = language;
      utterance.rate = settings().rate ?? 0.9;
      // Being cut off by the next phrase or by Stop is not a failure.
      utterance.onend = () => resolve(true); utterance.onerror = event => (event.error === 'interrupted' || event.error === 'canceled' ? resolve(false) : reject(new Error(`The built-in voice failed (${event.error || 'unknown error'}).`)));
      synth.cancel(); synth.speak(utterance);
    });
  }
  /** Speak one phrase. Resolves true when it played to the end, false when it was stopped or cut off by another phrase. */
  async function speak(text, language) {
    const phrase = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!phrase) return true;
    const provider = settings().provider;
    if (provider === 'off') throw new Error('Speech is turned off. Choose a provider in Courses settings.');
    stop();
    if (provider === 'browser') return browserSpeak(phrase, language);
    const key = `${provider}\n${language || ''}\n${phrase}`;
    if (!clips.has(key)) {
      const audio = await ctx.call('tts-speak', { text: phrase, ...(language ? { language } : {}) });
      const bytes = Uint8Array.from(atob(audio.base64), c => c.charCodeAt(0));
      clips.set(key, URL.createObjectURL(new Blob([bytes], { type: audio.mime })));
    }
    const player = new Audio(clips.get(key));
    current = player;
    const ended = await new Promise((resolve, reject) => {
      player.onended = () => resolve(true); player.onpause = () => resolve(player.ended);
      player.onerror = () => reject(new Error('The audio could not be played.'));
      player.play().catch(reject);
    });
    if (current === player) current = null;
    return ended;
  }
  /** A small play button; errors are shown beside it, never thrown at the page. */
  function playButton(parent, kit, getPhrase, signal, options = {}) {
    const wrap = el('span', 'cr-speak'), error = el('span', 'cr-error cr-speak-error'); parent.append(wrap);
    const play = async () => {
      error.textContent = '';
      const { text, language } = getPhrase();
      try { await speak(text, language); } catch (cause) { if (!signal.aborted) error.textContent = message(cause); }
    };
    kit.button(wrap, options.label ?? 'Play audio', play, signal, { variant: 'ghost', icon: speaker, iconOnly: !options.showLabel, size: options.showLabel ? 'sm' : 'icon-sm' });
    wrap.append(error);
    return { play, element: wrap };
  }
  return { speak, stop, enabled, playButton, subscribe, settingsChanged, icon: speaker };
}

/** ```say lang=ar-SY [hidden]``` in a lesson: the phrase with a play button. */
export function registerSayBlock(ctx, kit, speech) {
  if (typeof ctx.registerCodeBlock !== 'function') return () => {};
  return ctx.registerCodeBlock({ language: 'say', mount(container, block) {
    const meta = block.meta || '';
    const language = /(?:^|\s)lang(?:uage)?=["']?([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/.exec(meta)?.[1] ?? '';
    const hidden = /(?:^|\s)hidden(?:\s|$)/.test(meta);
    const text = block.source.replace(/\s+/g, ' ').trim();
    const root = el('span', `cr-root cr-say${hidden ? ' cr-say-hidden' : ''}`);
    container.append(root);
    if (block.incomplete || !text) { root.append(el('span', 'cr-say-text', hidden ? '…' : block.source)); return () => root.remove(); }
    let scope = null;
    const draw = () => {
      scope?.abort(); scope = new AbortController(); root.replaceChildren();
      const signal = AbortSignal.any([block.signal, scope.signal]);
      if (speech.enabled()) speech.playButton(root, kit, () => ({ text, language }), signal, hidden ? { label: 'Listen', showLabel: true } : {});
      if (!hidden) { const phrase = el('span', 'cr-say-text', text); phrase.dir = 'auto'; if (language) phrase.lang = language; root.append(phrase); }
      else if (!speech.enabled()) root.append(el('span', 'cr-muted', 'Audio is off (Courses settings → Speech), so this listening item cannot be played.'));
    };
    draw();
    const off = speech.subscribe(draw);
    return () => { off(); scope?.abort(); root.remove(); };
  } });
}
