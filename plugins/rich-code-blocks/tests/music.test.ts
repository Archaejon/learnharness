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
