'use strict';
// Reads an Anki deck package (.apkg) into plain notes, and maps notes to vocabulary rows.
// A package is a ZIP holding one SQLite collection. No media, scheduling or card templates are read.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');

const MAX_FILE_BYTES = 20_000_000; // 20 MB; as base64 this still fits the host's request buffer
const MAX_COLLECTION_BYTES = 256 * 1024 * 1024;
const MAX_NOTES = 50_000;
const MAX_ROWS = 5000;
const FIELD_LIMIT = 600; // the item field limit in domain.cjs
const TARGETS = ['term', 'meaning', 'reading', 'example', 'exampleMeaning'];
const COLLECTIONS = ['collection.anki21b', 'collection.anki21', 'collection.anki2'];
const OLDER_HINT = 'Export the deck from Anki again with "Support older Anki versions" ticked.';

// Messages written for the learner; anything else that escapes the SQLite read is reworded.
const fail = (message) => { throw Object.assign(new Error(message), { learner: true }); };

// ── ZIP ───────────────────────────────────────────────────────────────────
/** The central directory of a ZIP: name → entry. Stored and deflated entries only. */
function zipEntries(buffer) {
  const notZip = 'This is not an Anki package (.apkg) file.';
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) fail(notZip);
  let end = -1;
  for (let i = buffer.length - 22, stop = Math.max(0, buffer.length - 22 - 0xffff); i >= stop; i--) if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) fail('This Anki package is incomplete or damaged.');
  const count = buffer.readUInt16LE(end + 10), size = buffer.readUInt32LE(end + 12), start = buffer.readUInt32LE(end + 16);
  const zip64 = 'This Anki package uses the ZIP64 format, which is not supported. Export a smaller deck.';
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || (end >= 20 && buffer.readUInt32LE(end - 20) === 0x07064b50)) fail(zip64);
  if (start + size > end) fail('This Anki package is incomplete or damaged.');
  const entries = new Map();
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== 0x02014b50) fail('This Anki package is incomplete or damaged.');
    const flags = buffer.readUInt16LE(at + 8), method = buffer.readUInt16LE(at + 10);
    const compressedSize = buffer.readUInt32LE(at + 20), uncompressedSize = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28), extraLength = buffer.readUInt16LE(at + 30), commentLength = buffer.readUInt16LE(at + 32);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || offset === 0xffffffff) fail(zip64);
    entries.set(name, { name, encrypted: (flags & 1) !== 0, method, compressedSize, uncompressedSize, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function zipRead(buffer, entry) {
  if (entry.encrypted) fail('This Anki package is password-protected, which is not supported.');
  if (entry.method !== 0 && entry.method !== 8) fail(`This Anki package uses an unsupported compression method (${entry.method}).`);
  if (entry.uncompressedSize > MAX_COLLECTION_BYTES) fail('This Anki collection is too large to import.');
  const at = entry.offset;
  if (at + 30 > buffer.length || buffer.readUInt32LE(at) !== 0x04034b50) fail('This Anki package is incomplete or damaged.');
  const start = at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28);
  if (start + entry.compressedSize > buffer.length) fail('This Anki package is incomplete or damaged.');
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  try { return zlib.inflateRawSync(data, { maxOutputLength: MAX_COLLECTION_BYTES }); }
  catch (error) { fail(error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'This Anki collection is too large to import.' : 'This Anki package is incomplete or damaged.'); }
}

// ── collection ────────────────────────────────────────────────────────────
function collectionBytes(buffer) {
  const entries = zipEntries(buffer);
  const name = COLLECTIONS.find(candidate => entries.has(candidate));
  if (!name) fail('No Anki collection was found in this file. Export a deck from Anki as "Anki Deck Package (.apkg)".');
  let data = zipRead(buffer, entries.get(name));
  if (name === 'collection.anki21b') {
    if (typeof zlib.zstdDecompressSync !== 'function') fail(`This Anki package uses a newer compression that this app version cannot read. ${OLDER_HINT}`);
    try { data = zlib.zstdDecompressSync(data, { maxOutputLength: MAX_COLLECTION_BYTES }); }
    catch (error) { fail(error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'This Anki collection is too large to import.' : `This Anki collection could not be decompressed. ${OLDER_HINT}`); }
  }
  if (data.length < 100 || data.toString('latin1', 0, 16) !== 'SQLite format 3\0') fail('The collection inside this Anki package is not readable.');
  return data;
}
function openSqlite() {
  try { return require('node:sqlite').DatabaseSync; }
  catch { return fail('This app version cannot read Anki packages. Export the deck from Anki as "Notes in Plain Text" and paste it instead.'); }
}
/** Runs `read(all)` against the collection, where all(sql) returns every row. The copy on disk is removed afterwards. */
function withDatabase(bytes, read) {
  const DatabaseSync = openSqlite();
  const copy = Buffer.from(bytes);
  // A header that asks for write-ahead logging would make a read-only open create side files; no log ships in a package.
  if (copy[18] === 2) copy[18] = 1;
  if (copy[19] === 2) copy[19] = 1;
  // Newer collections declare name columns as COLLATE unicase, a collation only Anki registers; SQLite will not even scan
  // the `fields` table without it. This private copy is only ever scanned in full, so the built-in nocase stands in.
  for (let at = copy.indexOf('unicase', 0, 'latin1'); at >= 0; at = copy.indexOf('unicase', at + 7, 'latin1')) {
    if (at >= 8 && /^collate\s$/i.test(copy.toString('latin1', at - 8, at))) copy.write('nocase ', at, 'latin1');
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'courses-anki-'));
  let db;
  try {
    const file = path.join(directory, 'collection.sqlite');
    fs.writeFileSync(file, copy, { mode: 0o600 });
    db = new DatabaseSync(file, { readOnly: true });
    return read(sql => db.prepare(sql).all());
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const parseJson = (value) => { try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; } };

// ── field text ────────────────────────────────────────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', rarr: '→', larr: '←', times: '×', deg: '°', copy: '©', zwnj: '‌', zwj: '‍', lrm: '‎', rlm: '‏', shy: '' };
function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, name) => {
    if (name[0] !== '#') return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}
const CLOZE = /\{\{c\d+::((?:(?!\{\{|\}\}|::)[^])*)(?:::(?:(?!\{\{|\}\})[^])*)?\}\}/g;
/** One field as plain text. Returns the text and how many audio or image references were dropped. */
function plainText(html) {
  let media = 0;
  let value = String(html ?? '')
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<(script|style)\b[^]*?<\/\1\s*>/gi, ' ')
    .replace(/\[sound:[^\]]*\]/gi, () => { media++; return ' '; })
    .replace(/<img\b[^>]*>/gi, () => { media++; return ' '; })
    .replace(/<\/?(?:br|div|p|li|ul|ol|tr|td|th|table|h[1-6]|hr|blockquote)\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  for (let previous = null; previous !== value;) { previous = value; value = value.replace(CLOZE, '$1'); } // innermost first, for nested deletions
  value = decodeEntities(value).replace(/[\s ]+/g, ' ').trim();
  return { text: value, media };
}

// ── package → notes ───────────────────────────────────────────────────────
const deckLabel = (name) => String(name ?? '').split('\x1f').join('::');
/** @returns {{ decks: {id:string,name:string}[], notes: {deckName:string, noteType:string, fields:string[], fieldNames:string[], tags:string[]}[], notices: string[] }} */
function readApkg(buffer) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) fail('Choose an Anki package (.apkg) file.');
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (bytes.length > MAX_FILE_BYTES) fail('That file is larger than 20 MB. Export a smaller deck, or export without media.');
  const collection = collectionBytes(bytes);
  let raw;
  try {
    raw = withDatabase(collection, all => {
      const tables = new Set(all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name));
      if (!tables.has('notes') || !tables.has('cards')) fail('The collection inside this Anki package has no notes.');
      const noteTypes = new Map(), deckNames = new Map();
      let unnamed = false;
      // Newer collections keep note types, fields and decks in tables whose name columns use a collation only
      // Anki defines; NOT INDEXED keeps SQLite on the plain table so that collation is never needed.
      if (tables.has('notetypes') && tables.has('fields')) {
        for (const row of all('SELECT CAST(id AS TEXT) AS id, name FROM notetypes NOT INDEXED')) noteTypes.set(row.id, { name: String(row.name ?? ''), fields: [] });
        try { for (const row of all('SELECT CAST(ntid AS TEXT) AS ntid, ord, name FROM fields NOT INDEXED')) noteTypes.get(row.ntid)?.fields.push({ ord: Number(row.ord), name: String(row.name ?? '') }); }
        catch { unnamed = true; for (const type of noteTypes.values()) type.fields = []; }
      } else if (tables.has('col')) {
        for (const [id, model] of Object.entries(parseJson(all('SELECT models FROM col LIMIT 1')[0]?.models))) {
          noteTypes.set(String(id), { name: String(model?.name ?? ''), fields: (Array.isArray(model?.flds) ? model.flds : []).map((field, index) => ({ ord: Number.isInteger(field?.ord) ? field.ord : index, name: String(field?.name ?? '') })) });
        }
      }
      if (tables.has('decks')) for (const row of all('SELECT CAST(id AS TEXT) AS id, name FROM decks NOT INDEXED')) deckNames.set(row.id, deckLabel(row.name));
      else if (tables.has('col')) for (const [id, deck] of Object.entries(parseJson(all('SELECT decks FROM col LIMIT 1')[0]?.decks))) deckNames.set(String(id), deckLabel(deck?.name));
      // A note belongs to the deck of its first card; a card in a filtered deck counts for its home deck.
      const noteDeck = new Map();
      for (const row of all('SELECT CAST(nid AS TEXT) AS nid, CAST(CASE WHEN odid IS NOT NULL AND odid != 0 THEN odid ELSE did END AS TEXT) AS did, ord FROM cards')) {
        const seen = noteDeck.get(row.nid);
        if (!seen || Number(row.ord) < seen.ord) noteDeck.set(row.nid, { did: row.did, ord: Number(row.ord) });
      }
      const total = Number(all('SELECT COUNT(*) AS n FROM notes')[0].n);
      const rows = all(`SELECT CAST(id AS TEXT) AS id, CAST(mid AS TEXT) AS mid, CAST(flds AS TEXT) AS flds, CAST(tags AS TEXT) AS tags FROM notes ORDER BY id LIMIT ${MAX_NOTES}`);
      return { noteTypes, deckNames, noteDeck, total, rows, unnamed };
    });
  } catch (error) {
    if (error?.learner) throw error;
    fail('The collection inside this Anki package could not be read. It may be damaged, or made by an unsupported Anki version.');
  }
  const { noteTypes, deckNames, noteDeck, total, rows, unnamed } = raw;
  for (const type of noteTypes.values()) type.fieldNames = type.fields.sort((a, b) => a.ord - b.ord).map((field, index) => field.name.trim() || `Field ${index + 1}`);
  let media = 0;
  const usedDecks = new Map();
  const notes = rows.map(row => {
    const type = noteTypes.get(row.mid);
    const fields = String(row.flds ?? '').split('\x1f').map(value => { const plain = plainText(value); media += plain.media; return plain.text; });
    const fieldNames = fields.map((_, index) => type?.fieldNames[index] ?? `Field ${index + 1}`);
    const deckId = noteDeck.get(row.id)?.did;
    const deckName = (deckId !== undefined && deckNames.get(deckId)) || '';
    if (deckId !== undefined && deckName) usedDecks.set(deckId, deckName);
    return { deckName, noteType: type?.name || 'Note', fields, fieldNames, tags: String(row.tags ?? '').split(/\s+/).filter(Boolean) };
  });
  const notices = [];
  if (unnamed) notices.push('The field names in this package could not be read, so fields are numbered.');
  if (total > rows.length) notices.push(`This package has ${total.toLocaleString('en-GB')} notes; only the first ${rows.length.toLocaleString('en-GB')} were read.`);
  if (media) notices.push(media === 1 ? '1 media reference was skipped (audio and images are not imported).' : `${media.toLocaleString('en-GB')} media references were skipped (audio and images are not imported).`);
  const decks = [...usedDecks].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return { decks, notes, notices };
}

// ── notes → vocabulary rows ───────────────────────────────────────────────
function cleanMapping(mapping) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) fail('Choose which fields hold the word and the meaning.');
  const out = {};
  for (const [key, value] of Object.entries(mapping)) {
    if (!TARGETS.includes(key)) fail(`Unknown import target "${key}".`);
    if (value === undefined || value === null || value === '') continue;
    if (!Number.isInteger(value) || value < 0 || value > 999) fail('Choose a field from the list.');
    out[key] = value;
  }
  if (out.term === undefined || out.meaning === undefined) fail('Choose which fields hold the word and the meaning.');
  return out;
}
const clip = (value, max) => { const chars = [...value]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value; };
/** The same row shape trainer.parseImport returns, one vocabulary row per note. */
function ankiRows(notes, mapping, language) {
  if (!Array.isArray(notes) || !notes.length) fail('There are no notes to import.');
  const map = cleanMapping(mapping);
  const rows = [], problems = [];
  let left = 0;
  for (const [index, note] of notes.entries()) {
    const at = (key) => map[key] === undefined ? '' : String(note?.fields?.[map[key]] ?? '').trim();
    const term = at('term'), meaning = at('meaning');
    if (!term || !meaning) { problems.push(`Note ${index + 1}: empty word or meaning.`); continue; }
    if (term.length > FIELD_LIMIT || meaning.length > FIELD_LIMIT) { problems.push(`Note ${index + 1}: the word or meaning is longer than ${FIELD_LIMIT} characters.`); continue; }
    if (rows.length >= MAX_ROWS) { left++; continue; }
    const fields = { term, meaning };
    for (const key of ['reading', 'example', 'exampleMeaning']) { const value = at(key); if (value) fields[key] = clip(value, FIELD_LIMIT); }
    if (language) fields.language = language;
    rows.push({ kind: 'vocab', prompt: meaning, answer: term, fields });
  }
  if (left) problems.unshift(`Only the first ${MAX_ROWS.toLocaleString('en-GB')} notes were imported; ${left.toLocaleString('en-GB')} more were left out. Import one deck at a time.`);
  if (!rows.length) fail(problems[0] ?? 'There are no notes to import.');
  return { rows, problems };
}

/** Likely targets for a note type, from its field names: first field is the word, the next free one the meaning. */
function suggestMapping(fieldNames) {
  const names = fieldNames.map(name => String(name).toLowerCase());
  const find = (test, taken = []) => { const index = names.findIndex((name, i) => !taken.includes(i) && test(name)); return index < 0 ? undefined : index; };
  const isExample = name => /example|sentence|usage/.test(name), isGloss = name => /meaning|translat|english|definition|gloss/.test(name);
  const term = 0;
  const exampleMeaning = find(name => isExample(name) && isGloss(name), [term]);
  const example = find(name => isExample(name) && !isGloss(name), [term]);
  const reading = find(name => /reading|pronunc|translit|romaji|romani[sz]|pinyin|furigana|kana\b|phonetic|\bipa\b/.test(name) && !isExample(name), [term]);
  const taken = [term, reading, example, exampleMeaning].filter(i => i !== undefined);
  const meaning = find(name => isGloss(name), taken) ?? find(() => true, taken) ?? Math.min(1, names.length - 1);
  return { term, meaning, ...(reading !== undefined ? { reading } : {}), ...(example !== undefined ? { example } : {}), ...(exampleMeaning !== undefined ? { exampleMeaning } : {}) };
}

// ── two-step import: preview, then import by token ────────────────────────
/** Keeps the notes of the last few previewed packages so the import call need not resend the file. */
function createPreviews(max = 3) {
  const kept = new Map(); // token → { fieldSets: [{ fieldNames, notes }] }, oldest first
  function preview(base64) {
    if (typeof base64 !== 'string' || !base64) fail('Choose an Anki package (.apkg) file.');
    if (base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) fail('That file is larger than 20 MB. Export a smaller deck, or export without media.');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) fail('The file did not arrive intact. Choose the file again.');
    const { decks, notes, notices } = readApkg(Buffer.from(base64, 'base64'));
    if (!notes.length) fail('This Anki package has no notes.');
    const sets = new Map();
    for (const note of notes) {
      const key = JSON.stringify(note.fieldNames);
      if (!sets.has(key)) sets.set(key, { fieldNames: note.fieldNames, names: new Set(), notes: [] });
      const set = sets.get(key); set.names.add(note.noteType); set.notes.push(note);
    }
    const fieldSets = [...sets.values()].sort((a, b) => b.notes.length - a.notes.length);
    const token = randomUUID();
    kept.set(token, { fieldSets });
    while (kept.size > max) kept.delete(kept.keys().next().value);
    return {
      token, decks, noteCount: notes.length, notices,
      fieldSets: fieldSets.map(set => ({ name: [...set.names].join(', '), fieldNames: set.fieldNames, count: set.notes.length, sample: set.notes[0].fields.map(value => clip(value, 80)), suggested: suggestMapping(set.fieldNames) })),
    };
  }
  /** The vocabulary rows for one previewed note type, optionally from one deck (and its subdecks). */
  function rows({ token, fieldSetIndex, mapping, deckName }, language) {
    const entry = typeof token === 'string' && kept.has(token) ? kept.get(token) : fail('Choose the file again.');
    const set = Number.isInteger(fieldSetIndex) && fieldSetIndex >= 0 && fieldSetIndex < entry.fieldSets.length ? entry.fieldSets[fieldSetIndex] : fail('Choose a note type from the list.');
    const map = cleanMapping(mapping);
    if (Object.values(map).some(index => index >= set.fieldNames.length)) fail('Choose a field from the list.');
    if (deckName !== undefined && deckName !== null && typeof deckName !== 'string') fail('Choose a deck from the list.');
    const notes = deckName ? set.notes.filter(note => note.deckName === deckName || note.deckName.startsWith(`${deckName}::`)) : set.notes;
    if (!notes.length) fail('That deck has no notes of this type.');
    return ankiRows(notes, map, language);
  }
  return { preview, rows, forget: token => kept.delete(token), size: () => kept.size };
}

module.exports = { MAX_FILE_BYTES, MAX_ROWS, readApkg, ankiRows, plainText, suggestMapping, createPreviews };
