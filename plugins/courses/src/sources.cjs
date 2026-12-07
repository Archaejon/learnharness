'use strict';
// Open text sources for reading practice ("input"): Sefaria (Hebrew and Aramaic
// texts with translations), a Quran API (Arabic with translation and
// transliteration), Tatoeba (translated sentences in many languages) and any
// web page the learner points at. Everything here is read-only and keyless.
// Each source returns the same shape: { title, ref, language, segments, attribution }.
const { normalizeAnswer } = require('./answers.cjs');

const fail = (message) => { throw new Error(message); };
const MAX_SEGMENTS = 120;

// ── text helpers ──────────────────────────────────────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', thinsp: ' ', ensp: ' ', emsp: ' ', ndash: '–', mdash: '—', hellip: '…', lrm: '', rlm: '', zwj: '', zwnj: '‌' };
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') { const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10); return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''; }
    return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
  });
}
/** Footnote bodies are <i class="footnote"> blocks that contain further <i> tags, so they are removed by depth. */
function dropFootnotes(html) {
  let out = '', index = 0;
  const open = /<i\b[^>]*class="[^"]*\bfootnote\b[^"]*"[^>]*>/gi;
  for (let match; (match = open.exec(html));) {
    out += html.slice(index, match.index);
    let depth = 1, cursor = open.lastIndex;
    const tag = /<(\/?)i\b[^>]*>/gi; tag.lastIndex = cursor;
    for (let inner; depth > 0 && (inner = tag.exec(html));) { depth += inner[1] ? -1 : 1; cursor = tag.lastIndex; }
    index = depth > 0 ? html.length : cursor; open.lastIndex = index;
  }
  return out + html.slice(index);
}
/** Sefaria text carries display markup: footnotes, editorial tags, big/small letters. Keep the words. */
function cleanSefaria(html, { cantillation = false } = {}) {
  if (typeof html !== 'string') return '';
  let text = dropFootnotes(html
    .replace(/<sup[^>]*class="[^"]*footnote-marker[^"]*"[^>]*>.*?<\/sup>/gis, ''))
    .replace(/<span[^>]*class="[^"]*mam-spi-[^"]*"[^>]*>.*?<\/span>/gis, ' ') // {פ} / {ס} paragraph marks
    .replace(/<span[^>]*class="[^"]*mam-kq-k[^"]*"[^>]*>.*?<\/span>/gis, '') // ketiv, when the qere follows
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  text = decodeEntities(text);
  if (!cantillation) text = text.replace(/[֑-ֽ֯]/g, ''); // te'amim and meteg; vowel points stay
  return text.replace(/\s+/g, ' ').trim();
}
/** Visible text of an HTML page: scripts, styles and navigation dropped, blocks kept as lines. */
function pageText(html) {
  const title = decodeEntities((/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim());
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(html)?.[2] ?? /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const text = decodeEntities(main
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|button|select|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  return { title, text };
}
/** Words of a text in comparable form (no case, pointing, diacritics or punctuation). */
function tokens(text) {
  return String(text ?? '').split(/[\s־‐-―\-–—/]+/u).map(word => normalizeAnswer(word)).filter(Boolean);
}
// One-letter particles Arabic and Hebrew write attached to the next word, and the Arabic article.
const CLITICS = /^(?:[\u0648\u0641\u0628\u0644\u0643]|[\u05D5\u05D4\u05D1\u05DC\u05DB\u05DE\u05E9])(?=.{2,})/u;
const ARTICLE = /^(?:\u0639?\u0627\u0644|\u0644\u0644)(?=.{2,})/u;
/** A word counts as held if the learner has it as written, or without an attached particle or article. */
function holds(word, known) {
  if (known.has(word)) return true;
  let rest = word;
  for (let i = 0; i < 2; i++) { // at most "and" + "the": وال…, ובה…
    const stripped = ARTICLE.test(rest) ? rest.replace(ARTICLE, '') : CLITICS.test(rest) ? rest.replace(CLITICS, '') : null;
    if (!stripped) return false;
    if (known.has(stripped)) return true;
    rest = stripped;
  }
  return false;
}
/** The word without one attached particle or article, or null when it carries none. */
function stripParticle(word) {
  return ARTICLE.test(word) ? word.replace(ARTICLE, '') : CLITICS.test(word) ? word.replace(CLITICS, '') : null;
}
/** The script a language is normally written in, as a test for "is this sentence in that script". */
function scriptOf(tag) {
  const language = String(tag ?? '').toLowerCase().split('-')[0];
  if (['ar', 'fa', 'ur', 'ps', 'apc', 'arz', 'ary', 'pes'].includes(language)) return /[\u0600-\u06FF]/u;
  if (['he', 'yi', 'arc', 'heb'].includes(language)) return /[\u0590-\u05FF]/u;
  if (['ru', 'jdt', 'tg', 'uk', 'bg'].includes(language)) return /[\u0400-\u04FF]/u;
  if (language === 'el') return /[\u0370-\u03FF]/u;
  return null;
}
/** Share of a text's words the learner already holds. `known` is a Set of normalised words. */
function coverage(text, known) {
  const words = tokens(text);
  if (!words.length) return { words: 0, known: 0, share: 0, unknown: [] };
  const unknown = [];
  let held = 0;
  for (const word of words) { if (holds(word, known)) held++; else if (!unknown.includes(word)) unknown.push(word); }
  return { words: words.length, known: held, share: held / words.length, unknown: unknown.slice(0, 40) };
}

// ── language codes ────────────────────────────────────────────────────────
// BCP 47 (what courses store) → Tatoeba's ISO 639-3 codes.
const TATOEBA = {
  'ar-sy': 'apc', 'ar-lb': 'apc', 'ar-jo': 'apc', 'ar-ps': 'apc', apc: 'apc', 'ar-eg': 'arz', arz: 'arz', 'ar-ma': 'ary', ary: 'ary', 'ar-sa': 'ara', ar: 'ara', 'ar-iq': 'acm',
  fa: 'pes', 'fa-ir': 'pes', pes: 'pes', tg: 'tgk', he: 'heb', 'he-il': 'heb', jdt: 'jdt', yi: 'yid', arc: 'arc', az: 'aze', 'az-az': 'aze', ru: 'rus', 'ru-ru': 'rus',
  en: 'eng', 'en-gb': 'eng', 'en-us': 'eng', fr: 'fra', de: 'deu', es: 'spa', it: 'ita', pt: 'por', tr: 'tur', el: 'ell', la: 'lat', ka: 'kat', hy: 'hye', ku: 'kmr', ur: 'urd', hi: 'hin',
};
function tatoebaCode(tag) {
  const key = String(tag ?? '').trim().toLowerCase();
  return TATOEBA[key] ?? TATOEBA[key.split('-')[0]] ?? null;
}
const base = (tag) => String(tag ?? '').trim().toLowerCase().split('-')[0];
/** Which sources make sense for a course's language. */
function sourcesFor(tag) {
  const language = base(tag);
  return {
    tatoeba: !!tatoebaCode(tag),
    sefaria: ['he', 'arc', 'yi', 'jdt', 'lad'].includes(language) || !language,
    quran: language === 'ar' || ['apc', 'arz', 'ary'].includes(language),
    page: true,
  };
}

function createSources({ fetch: fetchLike = globalThis.fetch, signal, retryDelay = 400 } = {}) {
  async function request(url, label, { text = false } = {}) {
    let response;
    // Two retries with a growing pause on "busy" answers; these services ask clients to pace themselves.
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetchLike(url, {
          headers: { accept: text ? 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' : 'application/json', 'user-agent': 'LearnHarness-Courses/1 (reading practice)' },
          redirect: 'follow', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
        });
      } catch (error) { fail(`${label} could not be reached (${error.name === 'TimeoutError' ? 'timed out' : error.message}).`); }
      if (attempt >= 2 || (response.status !== 429 && response.status < 500)) break;
      await new Promise(resolve => setTimeout(resolve, retryDelay * 2 ** attempt));
    }
    if (!response.ok) fail(response.status === 404 ? `${label} has nothing at that reference.` : `${label} answered with an error (status ${response.status}).`);
    if (text) {
      const body = await response.text();
      if (body.length > 3_000_000) fail('That page is too large to import.');
      return body;
    }
    try { return await response.json(); } catch { fail(`${label} sent an unreadable answer.`); }
  }

  // ── Sefaria ─────────────────────────────────────────────────────────────
  async function sefariaNames(query) {
    const q = String(query ?? '').trim();
    if (q.length < 2) return [];
    const body = await request(`https://www.sefaria.org/api/name/${encodeURIComponent(q)}?limit=8`, 'Sefaria');
    const names = Array.isArray(body?.completions) ? body.completions.filter(x => typeof x === 'string') : [];
    return body?.is_ref && typeof body.ref === 'string' ? [body.ref, ...names.filter(n => n !== body.ref)].slice(0, 8) : names.slice(0, 8);
  }
  async function sefaria(reference, { cantillation = false } = {}) {
    const ref = String(reference ?? '').trim();
    if (!ref) fail('Give a reference, for example "Genesis 12:1-9", "Pirkei Avot 1" or "Berakhot 2a".');
    const body = await request(`https://www.sefaria.org/api/v3/texts/${encodeURIComponent(ref.replace(/\s+/g, '_'))}?version=primary&version=translation&return_format=default`, 'Sefaria');
    if (body?.error) fail(`Sefaria: ${String(body.error).slice(0, 200)}`);
    const versions = Array.isArray(body?.versions) ? body.versions : [];
    const primary = versions.find(v => v.isPrimary) ?? versions.find(v => v.language === 'he') ?? versions[0];
    const translation = versions.find(v => v !== primary && v.language === 'en') ?? versions.find(v => v !== primary) ?? null;
    if (!primary) fail(`Sefaria has no text for “${ref}”. Check the reference, or name a chapter or page of it.`);
    // Text is a string (one segment), a list (a section) or a list of lists (a range across sections).
    const flat = (value) => (Array.isArray(value) ? value.flatMap(flat) : [value]);
    const sectionRefs = Array.isArray(body.spanningRefs) && body.isSpanning ? body.spanningRefs : null;
    const labels = [];
    const label = (value, sectionIndex) => {
      if (Array.isArray(value) && value.some(Array.isArray)) { value.forEach((inner, i) => label(inner, i)); return; }
      const list = Array.isArray(value) ? value : [value];
      const section = sectionRefs?.[sectionIndex] ?? body.ref ?? ref;
      const start = Number(/(\d+)(?:-\d+)?$/.exec(String(section))?.[1]);
      const stem = String(section).replace(/[:.]?\d+(?:-\d+)?$/, '');
      const ranged = /\d+[:.]\d+(-\d+)?$/.test(String(section)) || (Array.isArray(body.sections) && body.sections.length >= (body.textDepth ?? 2));
      list.forEach((_, i) => labels.push(ranged && Number.isFinite(start) ? `${stem}:${start + i}`.replace('::', ':') : `${section}:${i + 1}`));
    };
    label(primary.text, 0);
    const targets = flat(primary.text), meanings = translation ? flat(translation.text) : [];
    const segments = targets.map((raw, i) => ({ ref: labels[i] ?? '', target: cleanSefaria(raw, { cantillation }), meaning: cleanSefaria(meanings[i] ?? '', { cantillation: true }) }))
      .filter(segment => segment.target);
    if (!segments.length) fail(`Sefaria returned no text for “${ref}”.`);
    if (segments.length > MAX_SEGMENTS) fail(`“${body.ref ?? ref}” has ${segments.length} segments. Ask for a shorter passage (one chapter or page, or a verse range).`);
    const credit = (v) => v ? { name: v.versionTitle ?? 'Unnamed version', license: v.license || 'unknown licence', url: v.versionSource || null } : null;
    return {
      source: 'sefaria', title: body.ref ?? ref, ref: body.ref ?? ref, language: primary.actualLanguage === 'arc' ? 'arc' : primary.actualLanguage || 'he',
      next: typeof body.next === 'string' ? body.next : null, previous: typeof body.prev === 'string' ? body.prev : null,
      url: `https://www.sefaria.org/${encodeURIComponent((body.ref ?? ref).replace(/\s+/g, '_')).replace(/%3A/g, '.')}`,
      segments, attribution: ['Text from Sefaria (sefaria.org).', ...[credit(primary), credit(translation)].filter(Boolean).map(c => `${c.name} (${c.license})`)].join(' '),
      translated: !!translation,
    };
  }

  // ── Quran ───────────────────────────────────────────────────────────────
  async function quran(reference) {
    const match = /^\s*(\d{1,3})\s*(?:[:.]\s*(\d{1,3})\s*(?:[-–]\s*(\d{1,3}))?)?\s*$/.exec(String(reference ?? ''));
    if (!match) fail('Give a surah number, optionally with verses: "112", "2:255" or "18:1-10".');
    const surah = Number(match[1]), from = match[2] ? Number(match[2]) : 1, to = match[3] ? Number(match[3]) : match[2] ? from : Infinity;
    if (surah < 1 || surah > 114) fail('Surah numbers run from 1 to 114.');
    if (to < from) fail('The last verse must not come before the first.');
    const body = await request(`https://api.alquran.cloud/v1/surah/${surah}/editions/quran-uthmani,en.sahih,en.transliteration`, 'The Quran service');
    const editions = Array.isArray(body?.data) ? body.data : [];
    const pick = (id) => editions.find(e => e?.edition?.identifier === id);
    const arabic = pick('quran-uthmani'), english = pick('en.sahih'), reading = pick('en.transliteration');
    if (!arabic?.ayahs?.length) fail('The Quran service returned no text.');
    const by = (edition) => new Map((edition?.ayahs ?? []).map(a => [a.numberInSurah, a.text]));
    const meanings = by(english), readings = by(reading);
    const segments = arabic.ayahs.filter(a => a.numberInSurah >= from && a.numberInSurah <= to).map(a => ({
      ref: `${surah}:${a.numberInSurah}`, target: String(a.text).replace(/\s+/g, ' ').trim(),
      reading: decodeEntities(String(readings.get(a.numberInSurah) ?? '').replace(/<[^>]+>/g, '')).trim() || undefined, meaning: String(meanings.get(a.numberInSurah) ?? '').trim(),
    }));
    if (!segments.length) fail(`Surah ${surah} has ${arabic.ayahs.length} verses; that range is outside it.`);
    if (segments.length > MAX_SEGMENTS) fail(`That is ${segments.length} verses. Ask for a range of at most ${MAX_SEGMENTS}, for example "${surah}:1-40".`);
    const range = segments.length === arabic.ayahs.length ? '' : ` ${segments[0].ref.split(':')[1]}${segments.length > 1 ? `–${segments.at(-1).ref.split(':')[1]}` : ''}`;
    return {
      source: 'quran', title: `${arabic.englishName} (${surah})${range ? `, verses${range}` : ''}`, ref: `${surah}${range ? `:${range.trim().replace('–', '-')}` : ''}`, language: 'ar',
      url: `https://quran.com/${surah}${Number.isFinite(to) ? `/${from}${to !== from ? `-${to}` : ''}` : ''}`,
      segments, attribution: 'Arabic text: Uthmani script (Tanzil). Translation: Saheeh International. Served by api.alquran.cloud.', translated: true,
    };
  }

  // ── Tatoeba ─────────────────────────────────────────────────────────────
  /** Translated sentences in the course language. Short ones first unless a word is searched. */
  async function tatoeba({ language, query = '', minWords = 3, maxWords = 12, limit = 40, translation = 'eng' }) {
    const code = tatoebaCode(language);
    if (!code) fail('Tatoeba has no sentences for this course\'s language.');
    const params = new URLSearchParams({ lang: code, 'trans:lang': translation, 'showtrans:lang': translation, sort: query.trim() ? 'relevance' : 'random', limit: String(Math.min(Math.max(limit, 1), 100)), word_count: `${minWords}-${maxWords}`, is_unapproved: 'no' });
    if (query.trim()) params.set('q', query.trim());
    const body = await request(`https://api.tatoeba.org/v1/sentences?${params}`, 'Tatoeba');
    const script = scriptOf(language);
    const rows = Array.isArray(body?.data) ? body.data : [];
    const sentences = rows.map(row => {
      const meaning = (Array.isArray(row.translations) ? row.translations.flat() : []).find(t => t?.lang === translation && typeof t.text === 'string');
      // Dialects are often entered in Latin letters; keep the sentences in the script the course reads.
      if (script && typeof row.text === 'string' && !script.test(row.text)) return null;
      return meaning && typeof row.text === 'string' ? { ref: `#${row.id}`, target: row.text.trim(), meaning: meaning.text.trim(), owner: row.owner ?? null } : null;
    }).filter(Boolean);
    return { code, total: body?.paging?.total ?? sentences.length, sentences };
  }

  // ── a web page ──────────────────────────────────────────────────────────
  async function page(address) {
    let url;
    try { url = new URL(String(address ?? '').trim()); } catch { fail('That is not a web address.'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('Only web pages (http or https) can be imported.');
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[?::1\]?$|0\.0\.0\.0)/i.test(url.hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname)) fail('Addresses on this computer or network cannot be imported.');
    const { title, text } = pageText(await request(url.href, 'That page', { text: true }));
    if (text.length < 40) fail('No readable text was found on that page. Copy the text and paste it instead.');
    return { title: title || url.hostname, text: text.slice(0, 40000), url: url.href, host: url.hostname };
  }

  return { sefaria, sefariaNames, quran, tatoeba, page };
}

module.exports = { createSources, cleanSefaria, pageText, tokens, coverage, holds, stripParticle, scriptOf, tatoebaCode, sourcesFor, decodeEntities, MAX_SEGMENTS };
