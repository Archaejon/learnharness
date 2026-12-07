// A `fretboard` fence: a chord shape or a set of positions on a guitar or oud neck, drawn as a
// diagram that can be played. Pure text in, SVG text out (the caller sanitises and mounts it).
import type { Note, Score, Sound } from "./music.ts";

interface Instrument { label: string; sound: Sound; /** MIDI pitch of each open string, lowest first. */ open: number[]; fretless?: boolean }
const INSTRUMENTS: Record<string, Instrument> = {
  guitar: { label: "Guitar", sound: "guitar", open: [40, 45, 50, 55, 59, 64] },
  dropd: { label: "Guitar, drop D", sound: "guitar", open: [38, 45, 50, 55, 59, 64] },
  dadgad: { label: "Guitar, DADGAD", sound: "guitar", open: [38, 45, 50, 55, 57, 62] },
  oud: { label: "Oud", sound: "oud", open: [36, 41, 45, 50, 55, 60], fretless: true },
};
const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const DEGREES = ["1", "♭2", "2", "♭3", "3", "4", "♭5", "5", "♭6", "6", "♭7", "7"];
/** "E", "B♭"; a quarter tone is named from the natural next to it: "E½♭", "F½♯". */
export function noteName(pitch: number): string {
  const whole = Math.floor(pitch + 1e-6), name = (p: number) => NAMES[((p % 12) + 12) % 12]!;
  if (pitch - whole <= 0.25) return name(whole);
  return name(whole + 1).length === 1 ? `${name(whole + 1)}½♭` : `${name(whole)}½♯`;
}
function degreeName(pitch: number, root: number): string {
  const interval = (((pitch - root) % 12) + 12) % 12, whole = Math.floor(interval + 1e-6);
  return DEGREES[whole]! + (interval - whole > 0.25 ? "+" : "");
}

interface Dot { string: number; fret: number; label?: string; root: boolean }
export interface Fretboard { title: string; instrument: Instrument; dots: Dot[]; muted: number[]; chord: boolean; from: number; to: number; labels: "names" | "degrees" | "fingers" | "none" }

const fretOf = (text: string, what: string): number => {
  const fret = Number(text);
  if (!/^\d{1,2}(\.5)?$/.test(text) || fret > 24) throw new Error(`${what}: "${text}" is not a fret (0 to 24, .5 for a quarter tone).`);
  return fret;
};
/** "x32010", or "x 10 12 12 11 10" when a fret has two digits: one entry per string, lowest first. */
function perString(value: string, strings: number, what: string): string[] {
  const parts = /[\s,-]/.test(value.trim()) ? value.trim().split(/[\s,-]+/) : [...value.trim()];
  if (parts.length !== strings) throw new Error(`${what} needs ${strings} entries, one per string from the lowest: got ${parts.length}.`);
  return parts;
}

export function parseFretboard(source: string): Fretboard {
  const fields = new Map<string, string>();
  for (const line of source.split("\n")) {
    if (!line.trim()) continue;
    const match = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(line);
    if (!match) throw new Error(`Each line is "name: value". Could not read: ${line.trim().slice(0, 60)}`);
    const key = match[1]!.toLowerCase();
    if (!["title", "instrument", "chord", "fingers", "notes", "roots", "frets", "labels"].includes(key)) throw new Error(`Unknown line "${key}:". Lines: title, instrument, chord, fingers, notes, roots, frets, labels.`);
    fields.set(key, match[2]!);
  }
  const instrument = INSTRUMENTS[(fields.get("instrument") ?? "guitar").toLowerCase()];
  if (!instrument) throw new Error(`instrument must be one of: ${Object.keys(INSTRUMENTS).join(", ")}.`);
  const strings = instrument.open.length, dots: Dot[] = [], muted: number[] = [];
  // String numbers are the player's: 1 is the highest string.
  const position = (token: string, what: string) => {
    const match = /^(\d):(\d{1,2}(?:\.5)?)(?:=(.{1,4}))?$/.exec(token);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > strings) throw new Error(`${what}: write each position as string:fret, string 1 being the highest (for example ${strings}:3). Got "${token}".`);
    return { string: strings - Number(match[1]), fret: fretOf(match[2]!, what), label: match[3] };
  };
  const chord = fields.has("chord");
  if (chord === fields.has("notes")) throw new Error('Give either "chord:" (a shape, one entry per string) or "notes:" (positions as string:fret).');
  if (chord) {
    const shape = perString(fields.get("chord")!, strings, "chord"), fingers = fields.has("fingers") ? perString(fields.get("fingers")!, strings, "fingers") : null;
    shape.forEach((entry, string) => {
      if (/^x$/i.test(entry)) { muted.push(string); return; }
      const finger = fingers?.[string];
      dots.push({ string, fret: fretOf(entry, "chord"), root: false, ...(finger && /^[1-4T]$/i.test(finger) ? { label: finger.toUpperCase() } : {}) });
    });
    if (!dots.length) throw new Error("The chord has no sounding string.");
  } else for (const token of fields.get("notes")!.split(/[\s,]+/).filter(Boolean)) {
    const dot = position(token, "notes");
    if (!dots.some(d => d.string === dot.string && d.fret === dot.fret)) dots.push({ ...dot, root: false });
  }
  if (dots.length > 80) throw new Error("Too many positions for one diagram.");
  for (const token of (fields.get("roots") ?? "").split(/[\s,]+/).filter(Boolean)) {
    const root = position(token, "roots"), dot = dots.find(d => d.string === root.string && d.fret === root.fret);
    if (!dot) throw new Error(`roots: ${token} is not one of the positions shown.`);
    dot.root = true;
  }
  const labels = (fields.get("labels") ?? (chord && fields.has("fingers") ? "fingers" : "names")).toLowerCase();
  if (!["names", "degrees", "fingers", "none"].includes(labels)) throw new Error("labels must be names, degrees, fingers or none.");
  if (labels === "degrees" && !dots.some(d => d.root)) throw new Error('labels: degrees needs "roots:" to count from.');
  const fretted = dots.map(d => d.fret).filter(f => f > 0);
  let from = fretted.length ? Math.max(1, Math.floor(Math.min(...fretted))) : 1, to = fretted.length ? Math.ceil(Math.max(...fretted)) : 3;
  if (fields.has("frets")) {
    const range = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(fields.get("frets")!);
    // 0-3 is a natural way to say "from the nut": open strings are drawn at the nut either way.
    if (!range || Number(range[2]) < 1 || Number(range[2]) > 24 || Number(range[2]) < Number(range[1])) throw new Error("frets: write a range such as 1-5.");
    from = Math.min(from, Math.max(1, Number(range[1]))); to = Math.max(to, Number(range[2]));
  } else if (to <= 4 || (from <= 3 && dots.some(d => d.fret === 0))) from = 1; // near the nut, or with open strings: show the nut
  to = Math.max(to, from + (chord ? 3 : 3));
  if (to - from > 16) throw new Error("That spans too many frets for one diagram. Split it into positions.");
  return { title: (fields.get("title") ?? "").slice(0, 80), instrument, dots, muted, chord, from, to, labels: labels as Fretboard["labels"] };
}

const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const pitchOf = (board: Fretboard, dot: Dot) => board.instrument.open[dot.string]! + dot.fret;

/** Chords are drawn upright as a chord box; scales and positions lie along the neck, low string at the bottom. */
export function drawFretboard(board: Fretboard): string {
  const strings = board.instrument.open.length, frets = board.to - board.from + 1, upright = board.chord;
  const along = upright ? 34 : 54, across = upright ? 26 : 24; // one fret, one string gap
  const margin = { head: board.title ? 52 : 30, side: 34, tail: 24 };
  const neck = frets * along, span = (strings - 1) * across;
  const width = upright ? span + margin.side * 2 + 20 : neck + margin.side * 2, height = upright ? neck + margin.head + margin.tail + 14 : span + margin.head + margin.tail + 16;
  // (a, s): distance along the neck from its start, and string index 0 = lowest.
  const at = (a: number, s: number): [number, number] => upright ? [margin.side + 10 + s * across, margin.head + 14 + a] : [margin.side + a, margin.head + 6 + (strings - 1 - s) * across];
  const root = board.dots.find(d => d.root), rootPitch = root ? pitchOf(board, root) : 0;
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`];
  const line = (a1: number, s1: number, a2: number, s2: number, extra: string) => { const [x1, y1] = at(a1, s1), [x2, y2] = at(a2, s2); out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000000" ${extra}/>`); };
  const text = (x: number, y: number, value: string, extra: string) => out.push(`<text x="${x}" y="${y}" text-anchor="middle" font-family="sans-serif" ${extra}>${escape(value)}</text>`);
  if (board.title) text(width / 2, 22, board.title, 'font-size="15" font-weight="bold" fill="#000000"');
  for (let s = 0; s < strings; s++) line(0, s, neck, s, `stroke-width="${(1 + (strings - 1 - s) * 0.22).toFixed(2)}"`);
  for (let f = 0; f <= frets; f++) {
    const nut = f === 0 && board.from === 1;
    // An oud has no frets: the lines only mark where the semitones lie.
    line(f * along, 0, f * along, strings - 1, nut ? 'stroke-width="4"' : board.instrument.fretless ? 'stroke-width="1" stroke-dasharray="3 4" stroke-opacity="0.55"' : 'stroke-width="1.2"');
  }
  for (let f = 0; f < frets; f++) {
    const number = board.from + f, [x, y] = at((f + (board.instrument.fretless ? 1 : 0.5)) * along, 0);
    if (upright) { if (f === 0 && board.from > 1) text(margin.side - 12, y + 4, `${number}fr`, 'font-size="11" fill="#000000" fill-opacity="0.7"'); }
    else text(x, y + 22, String(number), 'font-size="11" fill="#000000" fill-opacity="0.7"');
  }
  const mark = (s: number, value: string) => { const [x, y] = at(0, s); if (upright) text(x, y - 8, value, 'font-size="12" fill="#000000"'); else text(x - 16, y + 4, value, 'font-size="12" fill="#000000"'); };
  for (const s of board.muted) mark(s, "×");
  for (const dot of board.dots) {
    const label = dot.label ?? (board.labels === "names" ? noteName(pitchOf(board, dot)) : board.labels === "degrees" ? degreeName(pitchOf(board, dot), rootPitch) : "");
    const fill = dot.root ? "#d97706" : "#2f6fde";
    if (dot.fret === 0) {
      // An open string: a ring beside the nut.
      const [x, y] = at(0, dot.string), cx = upright ? x : x - 16, cy = upright ? y - 12 : y;
      out.push(`<circle cx="${cx}" cy="${cy}" r="${label && !upright ? 9 : 6}" fill="none" stroke="${dot.root ? fill : "#000000"}" stroke-width="1.6"/>`);
      if (label && !upright) text(cx, cy + 3.5, label, 'font-size="9.5" fill="#000000"');
      continue;
    }
    // A finger sits behind a fret, but on a fretless neck it sits on the place itself.
    const [x, y] = at((dot.fret - board.from + (board.instrument.fretless ? 1 : 0.5)) * along, dot.string);
    out.push(`<circle cx="${x}" cy="${y}" r="10" fill="${fill}"/>`);
    if (label) text(x, y + 3.8, label, `font-size="${label.length > 2 ? 8.5 : 10.5}" font-weight="bold" fill="#ffffff"`);
  }
  out.push("</svg>");
  return out.join("");
}

/** A chord is strummed from the lowest string; positions are played as a scale, up and back down. */
export function fretboardScore(board: Fretboard): Score {
  const pitches = board.dots.map(dot => ({ string: dot.string, pitch: pitchOf(board, dot) }));
  let notes: Note[];
  if (board.chord) {
    notes = pitches.sort((a, b) => a.string - b.string).map((p, i) => ({ start: i * 0.05, duration: 2.4, pitch: p.pitch, volume: 80 }));
    return { notes, seconds: 2.6, bpm: 0 };
  }
  const up = [...new Set(pitches.map(p => p.pitch))].sort((a, b) => a - b), order = up.length > 2 ? [...up, ...up.slice(0, -1).reverse()] : up;
  const step = 60 / 90 / 2; // eighth notes at 90
  notes = order.map((pitch, i) => ({ start: i * step, duration: step, pitch, volume: 85 }));
  return { notes, seconds: order.length * step, bpm: 90 };
}
export const fretboardSound = (board: Fretboard): Sound => board.instrument.sound;
