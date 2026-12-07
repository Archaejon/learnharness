import assert from "node:assert/strict";
import { test } from "node:test";
import { frequencyOf, parseMusicOptions, pluck } from "../src/music.ts";

test("fence options: tab, capo, sound and tempo", () => {
  assert.deepEqual(parseMusicOptions(""), { sound: "guitar" });
  const guitar = parseMusicOptions("tab=guitar capo=2 tempo=72");
  assert.deepEqual(guitar.tab, { label: "Guitar (%T)", tuning: ["E,", "A,", "D", "G", "B", "e"], capo: 2 });
  assert.equal(guitar.tempo, 72); assert.equal(guitar.sound, "guitar");
  const oud = parseMusicOptions("tab=oud");
  assert.deepEqual(oud.tab?.tuning, ["C,", "F,", "A,", "D", "G", "c"]); assert.equal(oud.sound, "oud", "an oud tab sounds like an oud");
  assert.equal(parseMusicOptions("tab=oud sound=guitar").sound, "guitar");
  assert.equal(parseMusicOptions("sound=oud").tab, undefined);
  assert.equal(parseMusicOptions("tab=none").tab, undefined);
  assert.throws(() => parseMusicOptions("tab=banjo"), /Unknown tab "banjo"/);
  assert.throws(() => parseMusicOptions("tempo=fast"), /tempo must be/);
  assert.throws(() => parseMusicOptions("loud"), /Unknown option "loud"/);
});

// The strongest repeat period of a signal, by autocorrelation with parabolic refinement.
function pitchOf(signal: Float32Array, rate: number, near: number): number {
  const from = Math.floor(rate / (near * 1.12)), to = Math.ceil(rate / (near / 1.12)), start = 2000, span = 8000;
  const at = (lag: number) => { let sum = 0; for (let i = start; i < start + span; i++) sum += signal[i]! * signal[i + lag]!; return sum; };
  let best = from, top = -Infinity;
  for (let lag = from; lag <= to; lag++) { const value = at(lag); if (value > top) { top = value; best = lag; } }
  const a = at(best - 1), b = at(best), c = at(best + 1);
  return rate / (best + (a - c) / (2 * (a - 2 * b + c)));
}
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);

test("the plucked string plays the pitch it is asked for, quarter tones included", () => {
  const rate = 44100;
  for (const pitch of [40, 52, 64, 76, 63.5, 58.5]) {
    const wanted = frequencyOf(pitch), heard = pitchOf(pluck(rate, wanted, 1, "guitar"), rate, wanted);
    assert.ok(Math.abs(cents(heard, wanted)) < 6, `MIDI ${pitch}: ${heard.toFixed(2)} Hz for ${wanted.toFixed(2)} Hz`);
  }
  // E half-flat sits halfway between E flat and E: clearly neither.
  const half = pitchOf(pluck(rate, frequencyOf(63.5), 1, "oud"), rate, frequencyOf(63.5));
  assert.ok(Math.abs(cents(half, frequencyOf(63)) - 50) < 8); assert.ok(Math.abs(cents(frequencyOf(64), half) - 50) < 8);
  const note = pluck(rate, 220, 0.5, "oud");
  assert.equal(note.length, 22050); assert.ok(note.every(Number.isFinite)); assert.ok(Math.max(...note) <= 1.01 && Math.max(...note) > 0.1);
  assert.equal(Math.abs(note[0]!), 0); assert.equal(Math.abs(note.at(-1)!), 0);
});

import { drawFretboard, fretboardScore, noteName, parseFretboard } from "../src/fretboard.ts";

test("fretboard: a chord shape is read per string, drawn upright and strummed", () => {
  const c = parseFretboard("title: C major\nchord: x32010\nfingers: x32010");
  assert.equal(c.chord, true); assert.deepEqual(c.muted, [0]); assert.equal(c.labels, "fingers");
  assert.deepEqual(c.dots.map(d => [d.string, d.fret, d.label]), [[1, 3, "3"], [2, 2, "2"], [3, 0, undefined], [4, 1, "1"], [5, 0, undefined]]);
  assert.deepEqual([c.from, c.to], [1, 4]);
  const score = fretboardScore(c);
  assert.deepEqual(score.notes.map(n => n.pitch), [48, 52, 55, 60, 64], "C E G C E, lowest string first");
  assert.ok(score.notes[1]!.start > score.notes[0]!.start);
  const svg = drawFretboard(c);
  assert.match(svg, /^<svg xmlns/); assert.match(svg, />C major</); assert.match(svg, />×</); assert.equal((svg.match(/<circle/g) ?? []).length, 5);
  const barre = parseFretboard("chord: x 10 12 12 11 10");
  assert.deepEqual([barre.from, barre.to], [10, 13]); assert.match(drawFretboard(barre), />10fr</);
  assert.throws(() => parseFretboard("chord: x3201"), /needs 6 entries/);
  assert.throws(() => parseFretboard("chord: xxxxxx"), /no sounding string/);
});

test("fretboard: positions with roots, note names or degrees, played as a scale", () => {
  const board = parseFretboard("title: A minor pentatonic\nnotes: 6:5 6:8 5:5 5:7 4:5 4:7 3:5 3:7 2:5 2:8 1:5 1:8\nroots: 6:5 4:7 1:5\nlabels: degrees");
  assert.equal(board.dots.length, 12); assert.equal(board.dots.filter(d => d.root).length, 3); assert.deepEqual([board.from, board.to], [5, 8]);
  const svg = drawFretboard(board);
  for (const degree of ["1", "♭3", "4", "5", "♭7"]) assert.ok(svg.includes(`>${degree}<`), degree);
  assert.equal((svg.match(/#d97706/g) ?? []).length, 3, "roots are highlighted");
  const score = fretboardScore(board);
  assert.equal(score.notes[0]!.pitch, 45); assert.equal(Math.max(...score.notes.map(n => n.pitch)), 72);
  assert.equal(score.notes.at(-1)!.pitch, 45, "up and back down");
  assert.match(drawFretboard(parseFretboard("notes: 6:3 5:2 4:0")), />G<.*>B<|>B<.*>G</s);
  assert.throws(() => parseFretboard("notes: 7:1"), /string 1 being the highest/);
  assert.throws(() => parseFretboard("notes: 6:5\nlabels: degrees"), /needs "roots:"/);
  assert.throws(() => parseFretboard("notes: 6:5\nroots: 5:5"), /not one of the positions/);
  assert.throws(() => parseFretboard("chord: x32010\nnotes: 6:5"), /either "chord:"/);
  assert.throws(() => parseFretboard("just some prose"), /name: value/);
  assert.throws(() => parseFretboard("notes: 6:1 1:24"), /too many frets/);
  assert.doesNotMatch(drawFretboard(parseFretboard('title: <script>alert(1)</script>\nnotes: 6:1')), /<script/);
});

test("fretboard: the oud is fretless and can hold a quarter tone", () => {
  const rast = parseFretboard("instrument: oud\nnotes: 2:0 2:2 2:3.5 1:0\nroots: 2:0");
  assert.equal(rast.instrument.sound, "oud");
  assert.deepEqual(fretboardScore(rast).notes.slice(0, 4).map(n => n.pitch), [55, 57, 58.5, 60], "G A B half-flat C");
  assert.match(drawFretboard(rast), /stroke-dasharray/);
  assert.equal(noteName(58.5), "B½♭"); assert.equal(noteName(65.5), "F½♯"); assert.equal(noteName(64), "E");
});

test("review: capo applies whichever side of tab= it is written on, and a quarter-tone first fret keeps the nut", async () => {
  assert.equal(parseMusicOptions("capo=2 tab=guitar").tab?.capo, 2);
  assert.equal(parseMusicOptions("tab=guitar capo=3").tab?.capo, 3);
  const { parseFretboard } = await import("../src/fretboard.ts");
  assert.equal(parseFretboard("instrument: oud\nnotes: 1:0.5 1:7").from, 1);
});
test("fretboard: a range written from fret 0 starts at the nut", () => {
  const board = parseFretboard("title: C major, open position\nnotes: 5:3 4:0 4:2 4:3 3:0 3:2 2:0 2:1\nroots: 5:3 2:1\nfrets: 0-3\nlabels: names");
  assert.equal(board.from, 1); assert.equal(board.to, 4);
  assert.throws(() => parseFretboard("notes: 5:3\nfrets: 0-0"), /range such as 1-5/);
});
