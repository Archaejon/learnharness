import type { PluginCodeBlockProps } from "learnharness-plugin-api";
import { CACHE_BYTES, CACHE_ENTRIES, LABELS, checkSource, checkSvgSize, type Language } from "./contract.ts";
import { sanitizeSvg } from "./svg.ts";
import { TexRunner } from "./tex-runner.ts";
import { Player, parseMusicOptions, type MusicOptions, type Note, type Score } from "./music.ts";
import { drawFretboard, fretboardScore, fretboardSound, parseFretboard } from "./fretboard.ts";

export class RenderCache {
  private entries = new Map<string, { svg: string; bytes: number }>();
  private bytes = 0;
  get(key: string): string | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key); this.entries.set(key, entry);
    return entry.svg;
  }
  set(key: string, svg: string): void {
    const bytes = new TextEncoder().encode(key + svg).byteLength;
    const previous = this.entries.get(key);
    if (previous) { this.bytes -= previous.bytes; this.entries.delete(key); }
    if (bytes > CACHE_BYTES) return;
    this.entries.set(key, { svg, bytes }); this.bytes += bytes;
    while (this.entries.size > CACHE_ENTRIES || this.bytes > CACHE_BYTES) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes; this.entries.delete(oldest);
    }
  }
  clear(): void { this.entries.clear(); this.bytes = 0; }
}

async function smiles(source: string, signal: AbortSignal): Promise<string> {
  const { default: SmilesDrawer } = await import("rich-code-blocks-smiles");
  signal.throwIfAborted();
  // One molecule, not a reaction, disconnected fragment list, or multiline prose.
  const molecule = source.trim();
  if (/[\s.>]/.test(molecule)) throw new Error("Use one SMILES molecule per block, without prose or reaction notation.");
  return new Promise((resolve, reject) => SmilesDrawer.parse(molecule, tree => {
    try {
      const drawer = new SmilesDrawer.SvgDrawer({ scale: 1 });
      const svg = drawer.draw(tree, null, "light");
      // Replace the library's .element/.sub stylesheet with static attributes;
      // generated CSS rules never enter the page or leak into the host.
      const options = drawer.opts as { fontSizeLarge: number; fontSizeSmall: number; fontFamily: string };
      for (const node of svg.querySelectorAll(".element, .sub")) {
        node.setAttribute("font-size", `${node.classList.contains("sub") ? options.fontSizeSmall : options.fontSizeLarge}pt`);
        node.setAttribute("font-family", options.fontFamily);
      }
      resolve(new XMLSerializer().serializeToString(svg));
    } catch (error) { reject(error); }
  }, reject));
}

interface AudioEvent { cmd?: string; pitch?: number; cents?: number; volume?: number; start?: number; duration?: number; gap?: number }
interface AudibleTune {
  setUpAudio(options: { qpm?: number; chordsOff?: boolean }): { tempo?: number; tracks: AudioEvent[][]; totalDuration: number };
  millisecondsPerMeasure(bpm?: number): number;
  getMeterFraction(): { num: number; den: number };
}
async function abc(source: string, options: MusicOptions, signal: AbortSignal): Promise<{ svg: string; score: Score }> {
  // Import only the visual rendering entry, not the editor or the sample-based synth. The build
  // omits its unused viewport resize listeners (documented in THIRD-PARTY.md). Sound comes from
  // this plugin's own plucked-string synthesis, fed by the tune's note sequence.
  const { default: renderAbc } = await import("abcjs/src/api/abc_tunebook_svg.js");
  signal.throwIfAborted();
  for (const header of ["X", "M", "L", "K"]) if (!new RegExp(`^${header}:[\\t ]*\\S`, "m").test(source)) {
    throw new Error("ABC requires X:, M:, L: and K: headers.");
  }
  if ((source.match(/^X:/gm) ?? []).length !== 1) throw new Error("Use one ABC tune per block.");
  const target = document.createElement("div");
  const tunes = renderAbc(target, source, { staffwidth: 700, add_classes: false, selectTypes: false, dragging: false,
    ...(options.tab ? { tablature: [{ instrument: "guitar" as const, label: options.tab.label, tuning: options.tab.tuning, capo: options.tab.capo }] } : {}) });
  const svg = target.querySelector("svg");
  if (tunes.length !== 1 || !svg || !svg.querySelector("path")) throw new Error("ABC did not produce a score.");
  // The library sizes the picture for the staff; a tablature staff's lowest string and its label fall
  // below that edge, so give the picture room for them.
  if (options.tab) {
    const height = parseFloat(svg.getAttribute("height") ?? ""), box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
    if (Number.isFinite(height)) svg.setAttribute("height", String(height + 28));
    if (box.length === 4 && box.every(Number.isFinite)) svg.setAttribute("viewBox", `${box[0]} ${box[1]} ${box[2]} ${box[3]! + 28}`);
  }
  return { svg: new XMLSerializer().serializeToString(svg), score: scoreOf(tunes[0] as unknown as AudibleTune, options, /^Q:/m.test(source)) };
}
/** The tune as timed notes. A tune that cannot be sequenced still shows its score, without a player. */
function scoreOf(tune: AudibleTune, options: MusicOptions, written: boolean): Score {
  try {
    // Without a tempo in the tune or on the fence, a practice pace and not the library's brisk default.
    const qpm = options.tempo ?? (written ? undefined : 90);
    const audio = tune.setUpAudio({ chordsOff: true, ...(qpm ? { qpm } : {}) });
    const bpm = qpm ?? audio.tempo ?? 90, meter = tune.getMeterFraction();
    // Event times are in whole notes; one measure is num/den of a whole note.
    // A tempo from the fence line (or the default) counts quarter notes in every metre, as documented;
    // a Q: written in the tune keeps its own beat unit.
    const perWhole = qpm ? 240 / qpm : tune.millisecondsPerMeasure(bpm) / 1000 / (meter.num / meter.den);
    const notes: Note[] = [];
    for (const track of audio.tracks) for (const event of track) {
      if (event.cmd !== "note" || typeof event.pitch !== "number" || typeof event.start !== "number" || !(event.duration! > 0)) continue;
      notes.push({ start: event.start * perWhole, duration: Math.max(0.05, (event.duration! - (event.gap ?? 0)) * perWhole), pitch: event.pitch + (event.cents ?? 0) / 100, volume: event.volume ?? 85 });
    }
    notes.sort((a, b) => a.start - b.start);
    // The tune's full length, so a closing rest is kept when it loops.
    const whole = Number((audio as { totalDuration?: number }).totalDuration);
    const seconds = Math.max(notes.reduce((end, note) => Math.max(end, note.start + note.duration), 0), Number.isFinite(whole) ? whole * perWhole : 0);
    return { notes: notes.slice(0, 4000), seconds, bpm };
  } catch { return { notes: [], seconds: 0, bpm: options.tempo ?? 120 }; }
}

/** Play/stop, speed and loop under a score. */
function controls(root: HTMLElement, score: Score, options: MusicOptions, signal: AbortSignal, picture?: SVGSVGElement): void {
  if (!score.notes.length) return;
  const bar = document.createElement("div"); bar.className = "rich-code-blocks-player";
  bar.dataset.notes = String(score.notes.length); bar.dataset.seconds = score.seconds.toFixed(2); bar.dataset.quarterTones = String(score.notes.filter(note => !Number.isInteger(note.pitch)).length);
  const play = document.createElement("button"); play.type = "button";
  const speed = document.createElement("input"); speed.type = "range"; speed.min = "40"; speed.max = "150"; speed.step = "5"; speed.value = "100"; speed.setAttribute("aria-label", "Playback speed");
  const tempo = document.createElement("span"); tempo.className = "rich-code-blocks-player-tempo";
  const loopLabel = document.createElement("label"), loop = document.createElement("input"); loop.type = "checkbox";
  loopLabel.append(loop, " Loop");
  const problem = document.createElement("span"); problem.setAttribute("role", "alert");
  const rate = () => Number(speed.value) / 100;
  const player = new Player(score, options.sound, () => { play.textContent = player.playing ? "■ Stop" : "▶ Play"; play.setAttribute("aria-pressed", String(player.playing)); });
  const showTempo = () => { tempo.textContent = score.bpm ? `${Math.round(score.bpm * rate())} bpm` : `${speed.value}%`; };
  const start = () => { problem.textContent = ""; player.play(rate(), () => loop.checked).catch(error => { player.stop(); problem.textContent = error instanceof Error ? error.message : "Could not play."; }); };
  play.textContent = "▶ Play"; play.setAttribute("aria-pressed", "false"); showTempo();
  play.addEventListener("click", () => { if (player.playing) player.stop(); else start(); }, { signal });
  speed.addEventListener("input", showTempo, { signal });
  speed.addEventListener("change", () => { if (player.playing) start(); }, { signal });
  signal.addEventListener("abort", () => player.dispose(), { once: true });
  const sound = document.createElement("span"); sound.className = "rich-code-blocks-player-tempo"; sound.textContent = options.sound === "oud" ? "oud" : "guitar";
  bar.append(play, speed, tempo, loopLabel, sound);
  if (options.hidden && picture) {
    // Listen first: the notation stays out of sight until asked for.
    picture.style.display = "none";
    const reveal = document.createElement("button"); reveal.type = "button"; reveal.textContent = "Show notation";
    reveal.addEventListener("click", () => { const shown = picture.style.display !== "none"; picture.style.display = shown ? "none" : ""; reveal.textContent = shown ? "Show notation" : "Hide notation"; }, { signal });
    bar.append(reveal);
  }
  bar.append(problem); root.append(bar);
}

export class RenderService {
  private readonly cache = new RenderCache();
  private readonly scores = new Map<string, Score>();
  private tex?: TexRunner;
  private disposed = false;
  private readonly lifetimes = new Set<() => void>();
  stopTex(): void { this.tex?.dispose(); this.tex = undefined; }
  clearCache(): void { this.cache.clear(); this.scores.clear(); }

  async mount(container: HTMLElement, block: PluginCodeBlockProps): Promise<() => void> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const root = document.createElement("div");
    root.className = "rich-code-blocks";
    root.dataset.language = block.language;
    const raw = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = block.source; raw.append(code); root.append(raw);
    const dispose = () => {
      controller.abort(); this.lifetimes.delete(dispose);
      block.signal.removeEventListener("abort", abort); root.remove();
    };
    if (this.disposed || block.signal.aborted) { dispose(); return dispose; }
    this.lifetimes.add(dispose);
    block.signal.addEventListener("abort", abort, { once: true });
    controller.signal.addEventListener("abort", () => { root.remove(); }, { once: true });
    container.append(root);
    if (block.incomplete) return dispose;
    try {
      const language = block.language as Language;
      checkSource(language, block.source);
      let music = language === "abc" ? parseMusicOptions(block.meta ?? "") : undefined;
      const key = language + "\0" + (block.meta ?? "") + "\0" + block.source;
      let output = this.cache.get(key), score = this.scores.get(key);
      if (!output || ((language === "abc" || language === "fretboard") && !score)) {
        if (language === "smiles") output = await smiles(block.source, controller.signal);
        else if (language === "abc") { const drawn = await abc(block.source, music!, controller.signal); output = drawn.svg; score = drawn.score; }
        else if (language === "fretboard") { const board = parseFretboard(block.source); output = drawFretboard(board); score = fretboardScore(board); }
        else if (language === "tikz") {
          this.tex ??= new TexRunner(new URL("./assets/tex-worker.js", import.meta.url), new URL("./assets/tex/", import.meta.url));
          output = await this.tex.render(block.source, controller.signal);
        } else throw new Error("Unsupported code-block language.");
      }
      if (this.disposed || controller.signal.aborted) { dispose(); return dispose; }
      checkSvgSize(output);
      if (language === "fretboard") music = { sound: fretboardSound(parseFretboard(block.source)) };
      const label = language === "smiles" ? LABELS.chemicalStructures : language === "abc" || language === "fretboard" ? LABELS.musicalNotation : LABELS.technicalDiagrams;
      const safe = sanitizeSvg(output, label, language);
      this.cache.set(key, output);
      if (score) { this.scores.delete(key); this.scores.set(key, score); if (this.scores.size > CACHE_ENTRIES) this.scores.delete(this.scores.keys().next().value!); }
      root.classList.add("rich-code-blocks--rendered");
      root.replaceChildren(safe);
      if (score && music) controls(root, score, music, controller.signal, safe);
      return dispose;
    } catch (error) {
      const wasAborted = controller.signal.aborted;
      dispose();
      if (wasAborted || this.disposed) return dispose;
      throw error; // The public host renderer boundary supplies error + readable raw source.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const dispose of this.lifetimes) dispose();
    this.lifetimes.clear(); this.stopTex(); this.cache.clear();
  }
}
