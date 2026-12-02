'use strict';
// Anki package import. Fixture packages are built here: a SQLite collection written with
// node:sqlite, wrapped by a tiny ZIP writer. No binary fixtures are committed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const anki = require('../src/anki.cjs');
const { activate } = require('../src/backend.cjs');
const { fakeHost } = require('./helpers.cjs');

let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* tests that need a collection are skipped */ }
const needsSqlite = DatabaseSync ? {} : { skip: 'node:sqlite is not available in this Node, so no fixture collection can be built' };
const needsZstd = DatabaseSync && typeof zlib.zstdCompressSync === 'function' ? {} : { skip: 'node:sqlite or zstd is not available in this Node' };

// ── fixture builders ──────────────────────────────────────────────────────
/** entries: [{ name, data, method?: 0 | 8, flags?: number }] */
function zip(entries, { count, locator = false } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), raw = Buffer.from(entry.data), method = entry.method ?? 8;
    const body = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(entry.flags ?? 0, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(zlib.crc32?.(raw) ?? 0, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6); header.writeUInt16LE(entry.flags ?? 0, 8); header.writeUInt16LE(method, 10);
    header.writeUInt32LE(zlib.crc32?.(raw) ?? 0, 16); header.writeUInt32LE(body.length, 20); header.writeUInt32LE(raw.length, 24); header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, name, body); central.push(header, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const zip64Locator = Buffer.alloc(locator ? 20 : 0); if (locator) zip64Locator.writeUInt32LE(0x07064b50, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count ?? entries.length, 8); end.writeUInt16LE(count ?? entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, zip64Locator, end]);
}
function database(build) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'courses-anki-test-'));
  try {
    const file = path.join(directory, 'c.sqlite');
    const db = new DatabaseSync(file);
    try { db.exec('BEGIN'); build(db); db.exec('COMMIT'); } finally { db.close(); }
    return fs.readFileSync(file);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
const NOTES = 'CREATE TABLE notes (id integer primary key, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld integer, csum integer, flags integer, data text)';
const CARDS = 'CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text)';
function addNotes(db, notes) {
  const note = db.prepare('INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, ?, 0, -1, ?, ?, 0, 0, 0, \'\')');
  const card = db.prepare('INSERT INTO cards (id, nid, did, ord, odid) VALUES (?, ?, ?, ?, ?)');
  let cardId = 5000;
  for (const [index, n] of notes.entries()) {
    const id = n.id ?? 1700000000000 + index;
    note.run(id, `g${index}`, n.mid, n.tags ?? '', n.fields.join('\x1f'));
    for (const [ord, c] of (n.cards ?? [{ did: 1 }]).entries()) card.run(cardId++, id, c.did, c.ord ?? ord, c.odid ?? 0);
  }
}
const MODELS = {
  100: { id: 100, name: 'Vocabulary', flds: [{ name: 'Meaning', ord: 1 }, { name: 'Word', ord: 0 }, { name: 'Reading', ord: 2 }, { name: 'Example sentence', ord: 3 }] },
  200: { id: 200, name: 'Cloze', flds: [{ name: 'Text', ord: 0 }, { name: 'Extra', ord: 1 }] },
};
const DECKS = { 1: { id: 1, name: 'Default' }, 10: { id: 10, name: 'Arabic::Levantine' }, 20: { id: 20, name: 'Filtered' }, 30: { id: 30, name: 'Unused' } };
/** The schema Anki wrote before 2.1.28: note types and decks as JSON in `col`. */
function oldCollection(notes, { models = MODELS, decks = DECKS } = {}) {
  return database(db => {
    db.exec(`CREATE TABLE col (id integer primary key, crt integer, mod integer, scm integer, ver integer, dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text); ${NOTES}; ${CARDS}`);
    db.prepare('INSERT INTO col (id, ver, conf, models, decks, dconf, tags) VALUES (1, 11, \'{}\', ?, ?, \'{}\', \'{}\')').run(JSON.stringify(models), JSON.stringify(decks));
    addNotes(db, notes);
  });
}
/** The current schema: note types, fields and decks in tables whose names use Anki's own `unicase` collation. */
function newCollection(notes) {
  const bytes = database(db => {
    db.exec(`CREATE TABLE col (id integer primary key, crt integer, mod integer, scm integer, ver integer, dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text); ${NOTES}; ${CARDS};
      CREATE TABLE notetypes (id integer NOT NULL PRIMARY KEY, name text NOT NULL COLLATE  nocase, mtime_secs integer, usn integer, config blob);
      CREATE UNIQUE INDEX idx_notetypes_name ON notetypes (name);
      CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE  nocase, config blob, PRIMARY KEY (ntid, ord)) WITHOUT ROWID;
      CREATE UNIQUE INDEX idx_fields_name_ntid ON fields (name, ntid);
      CREATE TABLE decks (id integer NOT NULL PRIMARY KEY, name text NOT NULL COLLATE  nocase, mtime_secs integer, usn integer, common blob, kind blob);
      CREATE UNIQUE INDEX idx_decks_name ON decks (name);
      INSERT INTO col (id, ver, conf, models, decks, dconf, tags) VALUES (1, 18, '', '', '', '', '');
      INSERT INTO notetypes (id, name) VALUES (100, 'Vocabulary');
      INSERT INTO fields (ntid, ord, name) VALUES (100, 1, 'Meaning'), (100, 0, 'Word'), (100, 2, 'Reading');
      INSERT INTO decks (id, name, common, kind) VALUES (1, 'Default', x'00', x'00'), (10, 'Arabic' || char(31) || 'Levantine', x'00', x'00');`);
    addNotes(db, notes);
  });
  // SQLite refuses to create a table with a collation it does not know, so the stored schema text is renamed
  // afterwards (same length), which is how Anki's own files read to a stock SQLite.
  let renamed = 0;
  for (let at = bytes.indexOf('COLLATE  nocase'); at >= 0; at = bytes.indexOf('COLLATE  nocase', at + 1)) { bytes.write('COLLATE unicase', at); renamed++; }
  assert.equal(renamed, 3);
  return bytes;
}
const apkg = (collection, name = 'collection.anki2', extra = []) => zip([{ name, data: collection }, { name: 'media', data: '{}' }, ...extra]);
const VOCAB = [
  { mid: 100, fields: ['بيت', 'house', 'bēt', 'هاد بيتي'], tags: ' nouns  unit1 ', cards: [{ did: 10 }, { did: 1 }] },
  { mid: 100, fields: ['شو', 'what', 'šū', ''], cards: [{ did: 20, odid: 10 }] },
  { mid: 100, fields: ['', 'missing word', '', ''] },
];
const B64 = buffer => buffer.toString('base64');

// ── ZIP and package errors (no SQLite needed) ─────────────────────────────
test('rejects files that are not readable Anki packages', () => {
  assert.throws(() => anki.readApkg(Buffer.from('term\tmeaning\n'.repeat(20))), /not an Anki package/);
  assert.throws(() => anki.readApkg(Buffer.alloc(0)), /not an Anki package/);
  assert.throws(() => anki.readApkg('collection'), /Choose an Anki package/);
  assert.throws(() => anki.readApkg(zip([{ name: 'media', data: '{}' }, { name: '0', data: 'x' }])), /No Anki collection was found/);
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki2', data: 'not a database, but long enough to be looked at as one'.repeat(4) }])), /not readable/);
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki2', data: 'secret', flags: 1 }])), /password-protected/);
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki2', data: 'x' }], { count: 0xffff })), /ZIP64/);
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki2', data: 'x' }], { locator: true })), /ZIP64/);
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki2', data: 'x', method: 12 }])), /unsupported compression method \(12\)/);
  const cut = zip([{ name: 'collection.anki2', data: 'x'.repeat(500), method: 0 }]);
  assert.throws(() => anki.readApkg(cut.subarray(0, cut.length - 30)), /incomplete or damaged/);
  assert.throws(() => anki.readApkg(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(anki.MAX_FILE_BYTES)])), /larger than 20 MB/);
});

// ── reading ───────────────────────────────────────────────────────────────
test('reads decks, field names in order, tags and each note\'s deck from an older collection', needsSqlite, () => {
  const { decks, notes, notices } = anki.readApkg(apkg(oldCollection(VOCAB)));
  assert.deepEqual(notices, []);
  assert.deepEqual(decks.map(d => d.name), ['Arabic::Levantine', 'Default'], 'only decks that hold notes are listed');
  assert.equal(notes.length, 3);
  assert.deepEqual(notes[0], { deckName: 'Arabic::Levantine', noteType: 'Vocabulary', fields: ['بيت', 'house', 'bēt', 'هاد بيتي'], fieldNames: ['Word', 'Meaning', 'Reading', 'Example sentence'], tags: ['nouns', 'unit1'] });
  assert.equal(notes[1].deckName, 'Arabic::Levantine', 'a card in a filtered deck counts for its home deck');
  assert.equal(notes[2].deckName, 'Default');
});

test('stored and deflated entries both read, and collection.anki21 wins over the placeholder collection.anki2', needsSqlite, () => {
  const real = oldCollection(VOCAB), placeholder = oldCollection([{ mid: 100, fields: ['Please update to the latest Anki version', 'x', '', ''] }]);
  for (const method of [0, 8]) {
    const { notes } = anki.readApkg(zip([{ name: 'collection.anki2', data: placeholder, method }, { name: 'collection.anki21', data: real, method }]));
    assert.equal(notes[0].fields[0], 'بيت');
  }
});

test('reads the current collection format: zstd-compressed, tables for note types, fields and decks', needsZstd, () => {
  const collection = newCollection(VOCAB.map(n => ({ ...n, fields: n.fields.slice(0, 3) })));
  // Without help, a stock SQLite cannot read the fields table of such a collection at all.
  const direct = database(db => { db.exec('CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE  nocase, PRIMARY KEY (ntid, ord)) WITHOUT ROWID'); });
  direct.write('COLLATE unicase', direct.indexOf('COLLATE  nocase'));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courses-anki-test-')), 'c.sqlite');
  try { fs.writeFileSync(file, direct); const db = new DatabaseSync(file); try { assert.throws(() => db.prepare('SELECT name FROM fields').all()); } finally { db.close(); } } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  const placeholder = oldCollection([{ mid: 100, fields: ['Please update', 'x', '', ''] }]);
  const { decks, notes } = anki.readApkg(zip([{ name: 'collection.anki2', data: placeholder }, { name: 'collection.anki21b', data: zlib.zstdCompressSync(collection), method: 0 }, { name: 'meta', data: Buffer.from([8, 3]) }]));
  assert.deepEqual(decks.map(d => d.name), ['Arabic::Levantine', 'Default']);
  assert.deepEqual(notes[0], { deckName: 'Arabic::Levantine', noteType: 'Vocabulary', fields: ['بيت', 'house', 'bēt'], fieldNames: ['Word', 'Meaning', 'Reading'], tags: ['nouns', 'unit1'] });
  assert.throws(() => anki.readApkg(zip([{ name: 'collection.anki21b', data: 'not zstd at all' }])), /could not be decompressed.*Support older Anki versions/);
});

test('long fields and thousands of notes survive the round trip', needsSqlite, () => {
  const long = 'كلمة '.repeat(4000).trim();
  const many = Array.from({ length: 3000 }, (_, i) => ({ mid: 100, fields: [`word ${i}`, i === 1234 ? long : `meaning ${i}`, '', ''] }));
  const { notes } = anki.readApkg(apkg(oldCollection(many)));
  assert.equal(notes.length, 3000);
  assert.equal(notes[1234].fields[1], long);
  assert.equal(notes[2999].fields[0], 'word 2999');
});

test('a note type missing from the collection still yields numbered fields; a collection without notes is refused', needsSqlite, () => {
  const { notes } = anki.readApkg(apkg(oldCollection([{ mid: 999, fields: ['a', 'b'] }, { mid: 200, fields: ['x', 'y', 'surplus'] }])));
  assert.deepEqual(notes[0].fieldNames, ['Field 1', 'Field 2']);
  assert.deepEqual(notes[1].fieldNames, ['Text', 'Extra', 'Field 3']);
  assert.throws(() => anki.readApkg(apkg(database(db => db.exec('CREATE TABLE other (x)')))), /has no notes/);
  const leftovers = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('courses-anki-') && !name.startsWith('courses-anki-test-'));
  assert.deepEqual(leftovers, [], 'the temporary copy of the collection is removed');
});

// ── field text ────────────────────────────────────────────────────────────
test('field text: tags, entities, cloze deletions and media', () => {
  assert.deepEqual(anki.plainText('<div><b>bēt</b><br>house&nbsp;&amp; home</div>'), { text: 'bēt house & home', media: 0 });
  assert.equal(anki.plainText('a&lt;b &#1576;&#x64A;&#x62A; &unknown; &quot;q&quot; it&#39;s').text, 'a<b بيت &unknown; "q" it\'s');
  assert.equal(anki.plainText('<style>.card { color: red }</style><span class="x">word</span><!-- note -->').text, 'word');
  assert.equal(anki.plainText('{{c1::Damascus::city}} is the capital of {{c2::Syria}}').text, 'Damascus is the capital of Syria');
  assert.equal(anki.plainText('{{c1::the {{c2::inner}} part::hint}}').text, 'the inner part');
  assert.deepEqual(anki.plainText('word [sound:bet.mp3]<img src="bet.jpg"> <IMG SRC=x>'), { text: 'word', media: 3 });
  assert.equal(anki.plainText('3 < 4 and 5 > 2').text, '3 < 4 and 5 > 2');
  assert.equal(anki.plainText(null).text, '');
});

test('media references are counted once across the package', needsSqlite, () => {
  const { notes, notices } = anki.readApkg(apkg(oldCollection([
    { mid: 100, fields: ['<div>بيت</div>[sound:a.mp3]', '<img src="house.png">house', '', ''] },
    { mid: 200, fields: ['{{c1::Paris::city}} is in <b>France</b>', '[sound:b.ogg]'] },
  ])));
  assert.deepEqual(notes.map(n => n.fields), [['بيت', 'house', '', ''], ['Paris is in France', '']]);
  assert.deepEqual(notices, ['3 media references were skipped (audio and images are not imported).']);
  const one = anki.readApkg(apkg(oldCollection([{ mid: 200, fields: ['a[sound:a.mp3]', 'b'] }])));
  assert.deepEqual(one.notices, ['1 media reference was skipped (audio and images are not imported).']);
});

// ── mapping ───────────────────────────────────────────────────────────────
const note = (...fields) => ({ deckName: 'D', noteType: 'T', fields, fieldNames: fields.map((_, i) => `F${i}`), tags: [] });
test('notes map to the rows the text import produces', () => {
  const { rows, problems } = anki.ankiRows([note('بيت', 'house', 'bēt', 'هاد بيتي', 'this is my house'), note('شو', 'what', '', '', ''), note('', 'orphan'), note('x', '  ')], { term: 0, meaning: 1, reading: 2, example: 3, exampleMeaning: 4 }, 'ar-SY');
  assert.deepEqual(rows, [
    { kind: 'vocab', prompt: 'house', answer: 'بيت', fields: { term: 'بيت', meaning: 'house', reading: 'bēt', example: 'هاد بيتي', exampleMeaning: 'this is my house', language: 'ar-SY' } },
    { kind: 'vocab', prompt: 'what', answer: 'شو', fields: { term: 'شو', meaning: 'what', language: 'ar-SY' } },
  ]);
  assert.deepEqual(problems, ['Note 3: empty word or meaning.', 'Note 4: empty word or meaning.']);
  assert.deepEqual(anki.ankiRows([note('a', 'b')], { term: 1, meaning: 0 }).rows[0], { kind: 'vocab', prompt: 'a', answer: 'b', fields: { term: 'b', meaning: 'a' } });
});
test('mapping problems: bad targets, over-long text and the row limit', () => {
  assert.throws(() => anki.ankiRows([note('a', 'b')], { term: 0 }), /word and the meaning/);
  assert.throws(() => anki.ankiRows([note('a', 'b')], { term: 0, meaning: 1.5 }), /Choose a field/);
  assert.throws(() => anki.ankiRows([note('a', 'b')], { term: 0, meaning: 1, colour: 2 }), /Unknown import target/);
  assert.throws(() => anki.ankiRows([], { term: 0, meaning: 1 }), /no notes/);
  assert.throws(() => anki.ankiRows([note('', '')], { term: 0, meaning: 1 }), /Note 1: empty word or meaning/);
  const long = anki.ankiRows([note('a', 'b', 'r'.repeat(900)), note('w'.repeat(601), 'm')], { term: 0, meaning: 1, reading: 2 });
  assert.equal(long.rows[0].fields.reading.length, 600);
  assert.match(long.problems[0], /Note 2: the word or meaning is longer than 600 characters/);
  const many = anki.ankiRows(Array.from({ length: 5003 }, (_, i) => note(`w${i}`, 'm')), { term: 0, meaning: 1 });
  assert.equal(many.rows.length, 5000);
  assert.match(many.problems[0], /Only the first 5,000 notes were imported; 3 more were left out/);
});
test('likely targets are suggested from field names', () => {
  assert.deepEqual(anki.suggestMapping(['Word', 'Meaning']), { term: 0, meaning: 1 });
  assert.deepEqual(anki.suggestMapping(['Kanji', 'Reading', 'English', 'Example Sentence', 'Sentence Translation']), { term: 0, meaning: 2, reading: 1, example: 3, exampleMeaning: 4 });
  assert.deepEqual(anki.suggestMapping(['Front', 'Pinyin', 'Back']), { term: 0, meaning: 2, reading: 1 });
  assert.deepEqual(anki.suggestMapping(['Only']), { term: 0, meaning: 0 });
});

// ── backend handlers ──────────────────────────────────────────────────────
async function list(t) {
  const host = fakeHost(t); activate(host.ctx);
  const state = await host.call('create-list', { title: 'Levantine words', language: 'ar-SY' });
  return { host, courseId: state.courses[0].id };
}
test('preview then import through the backend; a second import skips what is already there', needsSqlite, async t => {
  const { host, courseId } = await list(t);
  const file = apkg(oldCollection([...VOCAB, { mid: 200, fields: ['{{c1::Paris}} is in France', 'x'.repeat(200)], cards: [{ did: 1 }] }]));
  const preview = await host.call('anki-preview', { base64: B64(file) });
  assert.match(preview.token, /^[0-9a-f-]{36}$/);
  assert.equal(preview.noteCount, 4);
  assert.deepEqual(preview.decks.map(d => d.name), ['Arabic::Levantine', 'Default']);
  assert.deepEqual(preview.fieldSets.map(s => [s.name, s.count, s.fieldNames]), [['Vocabulary', 3, ['Word', 'Meaning', 'Reading', 'Example sentence']], ['Cloze', 1, ['Text', 'Extra']]]);
  assert.deepEqual(preview.fieldSets[0].sample, ['بيت', 'house', 'bēt', 'هاد بيتي']);
  assert.deepEqual(preview.fieldSets[0].suggested, { term: 0, meaning: 1, reading: 2, example: 3 });
  assert.equal([...preview.fieldSets[1].sample[1]].length, 80, 'samples are clipped');
  assert.equal(JSON.stringify(preview).includes('notes"'), false, 'the notes themselves stay in the backend');

  const input = { courseId, token: preview.token, fieldSetIndex: 0, mapping: preview.fieldSets[0].suggested, language: '' };
  assert.deepEqual(await host.call('anki-import', input), { added: 2, skipped: 0, problems: ['Note 3: empty word or meaning.'] });
  const items = await host.call('list-items', { courseId });
  assert.deepEqual(items.map(i => [i.kind, i.prompt, i.answer, i.fields]).sort((a, b) => a[1].localeCompare(b[1])), [
    ['vocab', 'house', 'بيت', { term: 'بيت', meaning: 'house', reading: 'bēt', example: 'هاد بيتي', language: 'ar-SY' }],
    ['vocab', 'what', 'شو', { term: 'شو', meaning: 'what', reading: 'šū', language: 'ar-SY' }],
  ]);
  assert.equal(items[0].schedule.state, 0, 'imported items are new: no Anki scheduling is carried over');
  assert.deepEqual(await host.call('anki-import', input), { added: 0, skipped: 2, problems: ['Note 3: empty word or meaning.'] });
  // One deck only, with its own language tag.
  await host.call('delete-items', { itemIds: items.map(i => i.id) });
  assert.deepEqual(await host.call('anki-import', { ...input, deckName: 'Arabic', language: 'apc' }), { added: 2, skipped: 0, problems: [] });
  assert.equal((await host.call('list-items', { courseId }))[0].fields.language, 'apc');
  await assert.rejects(host.call('anki-import', { ...input, deckName: 'Nowhere' }), /That deck has no notes of this type/);
});
test('import input is validated and unknown tokens ask for the file again', needsSqlite, async t => {
  const { host, courseId } = await list(t);
  const { token } = await host.call('anki-preview', { base64: B64(apkg(oldCollection(VOCAB))) });
  const good = { courseId, token, fieldSetIndex: 0, mapping: { term: 0, meaning: 1 }, language: '' };
  await assert.rejects(host.call('anki-import', { ...good, token: 'nope' }), /Choose the file again\./);
  await assert.rejects(host.call('anki-import', { ...good, token: undefined }), /Choose the file again\./);
  await assert.rejects(host.call('anki-import', { ...good, courseId: 'c_missing' }), /Course not found/);
  await assert.rejects(host.call('anki-import', { ...good, fieldSetIndex: 4 }), /Choose a note type/);
  await assert.rejects(host.call('anki-import', { ...good, mapping: { term: 0, meaning: 9 } }), /Choose a field from the list/);
  await assert.rejects(host.call('anki-import', { ...good, mapping: { term: 0 } }), /word and the meaning/);
  await assert.rejects(host.call('anki-import', { ...good, mapping: 'x' }), /word and the meaning/);
  await assert.rejects(host.call('anki-import', { ...good, language: 'not a tag' }), /language tag/);
  await assert.rejects(host.call('anki-import', { ...good, deckName: 7 }), /Choose a deck/);
  assert.deepEqual(await host.call('list-items', { courseId }), [], 'nothing was added by a refused import');
  // Only the three most recent previews are kept.
  const again = () => host.call('anki-preview', { base64: B64(apkg(oldCollection(VOCAB))) });
  const second = await again(); await again(); await again();
  await assert.rejects(host.call('anki-import', good), /Choose the file again\./);
  assert.equal((await host.call('anki-import', { ...good, token: second.token })).added, 2);
});
test('preview refuses missing, malformed, oversized and non-package input', async t => {
  const { host } = await list(t);
  await assert.rejects(host.call('anki-preview', {}), /Choose an Anki package/);
  await assert.rejects(host.call('anki-preview', { base64: 42 }), /Choose an Anki package/);
  await assert.rejects(host.call('anki-preview', { base64: 'not base64!' }), /did not arrive intact/);
  await assert.rejects(host.call('anki-preview', { base64: B64(Buffer.from('just some text, not a package at all')) }), /not an Anki package/);
  await assert.rejects(host.call('anki-preview', { base64: B64(zip([{ name: 'media', data: '{}' }])) }), /No Anki collection was found/);
  await assert.rejects(host.call('anki-preview', { base64: 'A'.repeat(Math.ceil(anki.MAX_FILE_BYTES / 3) * 4 + 4) }), /larger than 20 MB/);
});
test('a package without notes is refused at preview', needsSqlite, async t => {
  const { host } = await list(t);
  await assert.rejects(host.call('anki-preview', { base64: B64(apkg(oldCollection([]))) }), /has no notes/);
});
