'use strict';
// Text-to-speech for vocabulary and lesson phrases. The learner's own provider
// key is used; each distinct phrase is synthesised once and cached on disk.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWrite } = require('./atomic.cjs');
const { voiceFor } = require('./trainer.cjs');

const PROVIDERS = ['off', 'browser', 'azure', 'openai', 'elevenlabs'];
const KEYED = ['azure', 'openai', 'elevenlabs'];
const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];
const MAX_TEXT = 600;
const CACHE_LIMIT = 6000; // files; the oldest are pruned beyond this
const fail = (message) => { throw new Error(message); };
const xml = (value) => String(value).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

const defaults = () => ({
  provider: 'off', rate: 0.9, autoplay: true,
  azureRegion: '', openaiModel: 'gpt-4o-mini-tts', openaiVoice: 'coral', elevenModel: 'eleven_multilingual_v2', elevenVoiceId: '',
  voices: {}, // language tag → voice name, the learner's own choices (Azure voice names)
});
function validate(patch, old) {
  const allowed = new Set(Object.keys(defaults()));
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported speech setting: ${key}`);
  const s = { ...old, ...patch };
  if (!PROVIDERS.includes(s.provider)) fail('Unknown speech provider.');
  if (!Number.isFinite(s.rate) || s.rate < 0.5 || s.rate > 1.5) fail('Speech rate must be between 0.5 and 1.5.');
  if (typeof s.autoplay !== 'boolean') fail('Autoplay must be on or off.');
  if (typeof s.azureRegion !== 'string' || !/^[a-z0-9]{0,40}$/.test(s.azureRegion)) fail('The Azure region is a short lowercase name such as uksouth or westeurope.');
  if (typeof s.openaiModel !== 'string' || !/^[A-Za-z0-9._-]{1,60}$/.test(s.openaiModel)) fail('Invalid OpenAI speech model name.');
  if (!OPENAI_VOICES.includes(s.openaiVoice)) fail(`The OpenAI voice must be one of: ${OPENAI_VOICES.join(', ')}.`);
  if (typeof s.elevenModel !== 'string' || !/^[A-Za-z0-9._-]{1,60}$/.test(s.elevenModel)) fail('Invalid ElevenLabs model name.');
  if (typeof s.elevenVoiceId !== 'string' || !/^[A-Za-z0-9]{0,64}$/.test(s.elevenVoiceId)) fail('An ElevenLabs voice ID is letters and digits only.');
  if (!s.voices || typeof s.voices !== 'object' || Array.isArray(s.voices)) fail('Voices must map language tags to voice names.');
  const voices = {};
  for (const [tag, voice] of Object.entries(s.voices)) {
    if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag)) fail(`“${tag}” is not a language tag (use forms like ar-SY, fa, he-IL).`);
    if (typeof voice !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(voice)) fail(`Invalid voice name for ${tag}.`);
    voices[tag] = voice;
  }
  s.voices = voices;
  return s;
}

function createTts({ directory, fetch: fetchLike = globalThis.fetch, signal }) {
  const cacheDirectory = path.join(directory, 'tts-cache');
  const secretsFile = path.join(directory, 'secrets.json');
  const inFlight = new Map();
  function secrets() {
    try { const value = JSON.parse(fs.readFileSync(secretsFile, 'utf8')); return value && typeof value === 'object' ? value : {}; }
    catch (error) { if (error.code === 'ENOENT') return {}; throw new Error(`Could not read saved speech keys: ${error.message}`); }
  }
  function saveKey(provider, key) {
    if (!KEYED.includes(provider)) fail('That provider does not use a key.');
    if (typeof key !== 'string' || key.length > 400 || /\s/.test(key.trim())) fail('That does not look like an API key.');
    const next = secrets();
    if (key.trim()) next[provider] = key.trim(); else delete next[provider];
    fs.mkdirSync(directory, { recursive: true });
    atomicWrite(secretsFile, JSON.stringify(next)); // 0600 by construction
  }
  const keyFlags = () => { const s = secrets(); return Object.fromEntries(KEYED.map(p => [p, !!s[p]])); };

  async function request(url, init, label) {
    let response;
    try { response = await fetchLike(url, { ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) }); }
    catch (error) { fail(`${label} could not be reached: ${error.message}`); }
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.text()).replace(/\s+/g, ' ').slice(0, 200); } catch { /* status is enough */ }
      const hint = response.status === 401 || response.status === 403 ? ' Check the key (and region).' : response.status === 429 ? ' The provider is rate-limiting or the quota is used up.' : '';
      fail(`${label} refused the request (${response.status}).${hint}${detail ? ` ${detail}` : ''}`);
    }
    return response;
  }
  async function synthesise(settings, text, language) {
    const keys = secrets();
    if (settings.provider === 'azure') {
      if (!keys.azure || !settings.azureRegion) fail('Add your Azure Speech key and region in Courses settings.');
      const voice = voiceFor(settings, language) ?? fail(`No Azure voice is set for “${language || 'this language'}”. Choose one in Courses settings.`);
      const locale = voice.split('-').slice(0, 2).join('-');
      const percent = Math.round((settings.rate - 1) * 100);
      const ssml = `<speak version="1.0" xml:lang="${xml(locale)}"><voice name="${xml(voice)}"><prosody rate="${percent >= 0 ? '+' : ''}${percent}%">${xml(text)}</prosody></voice></speak>`;
      const response = await request(`https://${settings.azureRegion}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST', body: ssml,
        headers: { 'Ocp-Apim-Subscription-Key': keys.azure, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'learnharness-courses' },
      }, 'Azure Speech');
      return { voice, bytes: Buffer.from(await response.arrayBuffer()) };
    }
    if (settings.provider === 'openai') {
      if (!keys.openai) fail('Add your OpenAI key in Courses settings.');
      const response = await request('https://api.openai.com/v1/audio/speech', {
        method: 'POST', headers: { Authorization: `Bearer ${keys.openai}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: settings.openaiModel, voice: settings.openaiVoice, input: text, response_format: 'mp3', speed: settings.rate,
          ...(language ? { instructions: `Read this exactly as written, in the language or dialect with BCP 47 tag ${language}, clearly, for a language learner. Do not translate or add anything.` } : {}) }),
      }, 'OpenAI speech');
      return { voice: settings.openaiVoice, bytes: Buffer.from(await response.arrayBuffer()) };
    }
    if (settings.provider === 'elevenlabs') {
      if (!keys.elevenlabs || !settings.elevenVoiceId) fail('Add your ElevenLabs key and a voice ID in Courses settings.');
      const response = await request(`https://api.elevenlabs.io/v1/text-to-speech/${settings.elevenVoiceId}?output_format=mp3_44100_128`, {
        method: 'POST', headers: { 'xi-api-key': keys.elevenlabs, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: settings.elevenModel, voice_settings: { speed: Math.min(1.2, Math.max(0.7, settings.rate)) } }),
      }, 'ElevenLabs');
      return { voice: settings.elevenVoiceId, bytes: Buffer.from(await response.arrayBuffer()) };
    }
    fail(settings.provider === 'browser' ? 'The built-in browser voice is played by the app window, not this service.' : 'Speech is turned off. Choose a provider in Courses settings.');
  }
  function prune() {
    try {
      const files = fs.readdirSync(cacheDirectory).filter(f => f.endsWith('.mp3'));
      if (files.length <= CACHE_LIMIT) return;
      const aged = files.map(f => ({ f, at: fs.statSync(path.join(cacheDirectory, f)).mtimeMs })).sort((a, b) => a.at - b.at);
      for (const { f } of aged.slice(0, files.length - CACHE_LIMIT)) fs.unlinkSync(path.join(cacheDirectory, f));
    } catch { /* cache hygiene must never fail a request */ }
  }
  /** Resolve MP3 audio for a phrase, from the cache when the same phrase, voice and rate were used before. */
  async function speak(settings, input) {
    const text = typeof input?.text === 'string' ? input.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) fail('Nothing to say.');
    if (text.length > MAX_TEXT) fail(`Speech is limited to ${MAX_TEXT} characters at a time.`);
    const language = typeof input.language === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(input.language) ? input.language : '';
    if (!KEYED.includes(settings.provider)) return synthesise(settings, text, language);
    const voiceKey = settings.provider === 'azure' ? voiceFor(settings, language) : settings.provider === 'openai' ? `${settings.openaiModel}/${settings.openaiVoice}/${language}` : `${settings.elevenModel}/${settings.elevenVoiceId}`;
    const id = createHash('sha256').update(JSON.stringify([settings.provider, voiceKey, settings.rate, text])).digest('hex');
    const file = path.join(cacheDirectory, `${id}.mp3`);
    try { return { mime: 'audio/mpeg', base64: fs.readFileSync(file).toString('base64'), cached: true }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!inFlight.has(id)) {
      inFlight.set(id, (async () => {
        const { bytes } = await synthesise(settings, text, language);
        if (bytes.length < 64) fail('The speech provider returned no audio.');
        fs.mkdirSync(cacheDirectory, { recursive: true, mode: 0o700 });
        atomicWrite(file, bytes); prune();
        return bytes;
      })().finally(() => inFlight.delete(id)));
    }
    const bytes = await inFlight.get(id);
    return { mime: 'audio/mpeg', base64: bytes.toString('base64'), cached: false };
  }
  /** The provider's own list, so voice names never depend on a hard-coded table. */
  async function azureVoices(settings) {
    const keys = secrets();
    if (!keys.azure || !settings.azureRegion) fail('Add your Azure Speech key and region first.');
    const response = await request(`https://${settings.azureRegion}.tts.speech.microsoft.com/cognitiveservices/voices/list`, { headers: { 'Ocp-Apim-Subscription-Key': keys.azure } }, 'Azure Speech');
    const list = await response.json();
    return (Array.isArray(list) ? list : []).map(v => ({ name: v.ShortName, locale: v.Locale, gender: v.Gender, label: v.LocalName || v.DisplayName })).filter(v => typeof v.name === 'string' && typeof v.locale === 'string');
  }
  function clearCache() { try { fs.rmSync(cacheDirectory, { recursive: true, force: true }); } catch { /* nothing cached */ } }
  return { speak, saveKey, keyFlags, azureVoices, clearCache };
}

module.exports = { PROVIDERS, KEYED, OPENAI_VOICES, MAX_TEXT, defaults, validate, createTts };
