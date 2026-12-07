// What an `abc` fence can ask for beyond the score: a tablature staff, and how it sounds.
// Written on the fence line: ```abc tab=guitar sound=oud tempo=80 capo=2

export type Sound = "guitar" | "oud";
export interface MusicOptions {
  /** Tablature staff under the score, or none. */
  tab?: { label: string; tuning: string[]; capo: number };
  sound: Sound;
  /** Quarter notes per minute; overrides the tune's own Q: when given. */
  tempo?: number;
  /** Ear training: only the player shows until the learner asks for the notation. */
  hidden?: boolean;
}
export interface Note { /** Seconds from the start at the written tempo. */ start: number; duration: number; /** MIDI pitch, may be fractional for quarter tones. */ pitch: number; volume: number }
export interface Score { notes: Note[]; seconds: number; bpm: number }

// Low string first, in ABC pitch names. The oud is the common Arabic tuning C F A d g c'.
const TUNINGS: Record<string, { label: string; tuning: string[] }> = {
  guitar: { label: "Guitar (%T)", tuning: ["E,", "A,", "D", "G", "B", "e"] },
  dropd: { label: "Guitar, drop D (%T)", tuning: ["D,", "A,", "D", "G", "B", "e"] },
  dadgad: { label: "Guitar, DADGAD (%T)", tuning: ["D,", "A,", "D", "G", "A", "d"] },
  oud: { label: "Oud (%T)", tuning: ["C,", "F,", "A,", "D", "G", "c"] },
};
export const TAB_NAMES = Object.keys(TUNINGS);

export function parseMusicOptions(meta: string): MusicOptions {
  const options: MusicOptions = { sound: "guitar" };
  let soundGiven = false;
  for (const part of meta.trim().split(/\s+/).filter(Boolean)) {
    const [key, value = ""] = part.split("=", 2) as [string, string?];
    if (key === "hidden" && !value) { options.hidden = true; continue; }
    if (key === "tab") {
      if (value === "none" || value === "off") continue;
      const tuning = TUNINGS[value];
      if (!tuning) throw new Error(`Unknown tab "${value}". Use one of: ${TAB_NAMES.join(", ")}.`);
      options.tab = { ...tuning, capo: options.tab?.capo ?? 0 };
      if (!soundGiven && value === "oud") options.sound = "oud";
    } else if (key === "capo") {
      const capo = Number(value);
      if (!Number.isInteger(capo) || capo < 0 || capo > 12) throw new Error("capo must be a whole number from 0 to 12.");
      if (options.tab) options.tab.capo = capo;
    } else if (key === "sound") {
      if (value !== "guitar" && value !== "oud") throw new Error('sound must be "guitar" or "oud".');
      options.sound = value; soundGiven = true;
    } else if (key === "tempo") {
      const tempo = Number(value);
      if (!Number.isFinite(tempo) || tempo < 20 || tempo > 300) throw new Error("tempo must be between 20 and 300.");
      options.tempo = tempo;
    } else throw new Error(`Unknown option "${key}". Options: tab=, capo=, sound=, tempo=, hidden.`);
  }
  return options;
}

/** Plucked-string synthesis (Karplus–Strong) so that playback needs no samples, works offline, and
 * plays any pitch exactly, including the quarter tones of maqam music. */
export function pluck(rate: number, frequency: number, seconds: number, sound: Sound): Float32Array {
  const length = Math.max(1, Math.floor(rate * seconds)), out = new Float32Array(length);
  // An oud course is two strings a few cents apart; a guitar string is one.
  const voices = sound === "oud" ? [frequency * 0.9985, frequency * 1.0015] : [frequency];
  const decay = sound === "oud" ? 0.9935 : 0.9962, bright = sound === "oud" ? 0.75 : 0.5;
  let seed = Math.floor(frequency * 1000) | 1;
  const random = () => { seed = (seed * 1664525 + 1013904223) | 0; return (seed >>> 8) / 8388608 - 1; };
  for (const f of voices) {
    // The averaging in the loop delays the wave by half a sample; take that off the delay line.
    const period = rate / f - 0.5, size = Math.ceil(period) + 2, line = new Float32Array(size);
    // The pluck: noise, smoothed more for the rounder guitar tone.
    let previous = 0;
    for (let i = 0; i < size; i++) { const noise = random(); previous = bright * noise + (1 - bright) * previous; line[i] = previous; }
    const whole = Math.floor(period), fraction = period - whole;
    let write = 0;
    for (let n = 0; n < length; n++) {
      // Read one period back with a fractional delay, so the pitch is exact.
      const a = line[(write - whole + size * 2) % size]!, b = line[(write - whole - 1 + size * 2) % size]!, c = line[(write - whole - 2 + size * 2) % size]!;
      const here = a + (b - a) * fraction, before = b + (c - b) * fraction;
      const value = n < size ? line[write]! : decay * 0.5 * (here + before);
      line[write] = value; out[n] = out[n]! + value / voices.length; write = (write + 1) % size;
    }
  }
  // A short fade at both ends: no click when a note starts or is cut off.
  const fadeIn = Math.min(length, Math.floor(rate * 0.003)), fadeOut = Math.min(length, Math.floor(rate * 0.06));
  for (let i = 0; i < fadeIn; i++) out[i]! *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) out[length - 1 - i]! *= i / fadeOut;
  return out;
}
export const frequencyOf = (pitch: number): number => 440 * 2 ** ((pitch - 69) / 12);

/** Plays a score with the Web Audio API. One per mounted block; nothing is created until Play. */
export class Player {
  private context?: AudioContext;
  private gain?: GainNode;
  private sources: AudioBufferSourceNode[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private readonly buffers = new Map<string, AudioBuffer>();
  playing = false;
  constructor(private readonly score: Score, private readonly sound: Sound, private readonly onState: () => void) {}

  /** `rate` is the speed relative to the written tempo; `loop` starts again at the end. */
  async play(rate: number, loop: () => boolean): Promise<void> {
    this.stop();
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) throw new Error("This browser cannot play audio.");
    this.context ??= new Context();
    if (this.context.state === "suspended") await this.context.resume();
    const context = this.context, gain = context.createGain();
    gain.gain.value = 0.6; gain.connect(context.destination); this.gain = gain;
    this.playing = true; this.onState();
    const begin = context.currentTime + 0.08;
    for (const note of this.score.notes) {
      // A plucked string rings on past its written length, as on the instrument.
      const seconds = Math.min(4, note.duration / rate + 0.35);
      const key = `${note.pitch}:${Math.round(seconds * 50)}`;
      let buffer = this.buffers.get(key);
      if (!buffer) {
        const data = pluck(context.sampleRate, frequencyOf(note.pitch), Math.round(seconds * 50) / 50, this.sound);
        buffer = context.createBuffer(1, data.length, context.sampleRate); buffer.getChannelData(0).set(data);
        if (this.buffers.size < 400) this.buffers.set(key, buffer);
      }
      const source = context.createBufferSource(), level = context.createGain();
      level.gain.value = Math.min(1, Math.max(0.15, note.volume / 127));
      source.buffer = buffer; source.connect(level); level.connect(gain); source.start(begin + note.start / rate);
      this.sources.push(source);
    }
    this.timer = setTimeout(() => {
      if (loop() && this.playing) void this.play(rate, loop).catch(() => this.stop());
      else this.stop();
    }, (this.score.seconds / rate + (loop() ? 0.1 : 0.6)) * 1000);
  }
  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const source of this.sources.splice(0)) { try { source.stop(); } catch { /* not started yet */ } source.disconnect(); }
    this.gain?.disconnect(); this.gain = undefined;
    if (this.playing) { this.playing = false; this.onState(); }
  }
  dispose(): void { this.stop(); void this.context?.close().catch(() => {}); this.context = undefined; this.buffers.clear(); }
}
