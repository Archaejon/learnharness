export const FAMILIES = ["chemicalStructures", "musicalNotation", "technicalDiagrams"] as const;
export type Family = typeof FAMILIES[number];
export type Language = "smiles" | "abc" | "fretboard" | "tikz";
export interface Settings {
  version: 1;
  revision: number;
  chemicalStructures: boolean;
  musicalNotation: boolean;
  technicalDiagrams: boolean;
}
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  version: 1, revision: 0, chemicalStructures: false, musicalNotation: false, technicalDiagrams: false,
});
export const LANGUAGES: Record<Family, readonly Language[]> = {
  chemicalStructures: ["smiles"], musicalNotation: ["abc", "fretboard"], technicalDiagrams: ["tikz"],
};
export const LABELS: Record<Family, string> = {
  chemicalStructures: "Chemical structures", musicalNotation: "Musical notation", technicalDiagrams: "Technical diagrams",
};
export const INSTRUCTIONS: Record<Family, string> = {
  chemicalStructures: "For chemical structures, use a smiles fenced code block containing one SMILES molecule. Write explanations outside the block; do not author raw SVG.",
  musicalNotation: [
    "For musical notation, use an abc fenced code block containing one complete ABC tune with X:, M:, L: and K: headers. It renders the score with a player under it: the learner can play it, slow it down or speed it up, and loop it. Do not author raw SVG.",
    "Options go on the fence line after abc. tab=guitar adds a guitar tablature staff under the notes (also tab=dropd, tab=dadgad; capo=2 with a tab). tab=oud adds an oud staff in the tuning C F A d g c' and plays with an oud sound; sound=oud or sound=guitar chooses the sound without a tab. tempo=80 sets quarter notes per minute, overriding Q: in the tune. Example fence line: abc tab=guitar tempo=72",
    "Write guitar music where it sounds on the tab, one octave below the usual treble-clef guitar notation (the open low E string is E,). Keep each block short enough to practise as one idea: a scale, a riff, a phrase, a chord arpeggio. Chord symbols in quotes are drawn above the staff but not played.",
    "Quarter tones for maqam music are written with half accidentals, ^/ for half sharp and _/ for half flat (E half-flat is _/E), and are played at their true pitch. A tablature staff cannot show a quarter tone, so leave tab off for those phrases.",
    "For ear training, add hidden to the fence line (abc hidden): the learner gets only the player and a button that reveals the notation, so they can listen, answer, then check.",
    "For a chord shape or positions on the neck, use a fretboard fenced code block: lines of name: value. A chord: title: C major / chord: x32010 (one entry per string from the lowest; x = not played, 0 = open; separate with spaces when a fret has two digits) / optional fingers: x32010. A scale or pattern: title: A minor pentatonic / notes: 6:5 6:8 5:5 5:7 4:5 4:7 (string:fret, string 1 = the highest) / roots: 6:5 4:7 (highlighted) / optional frets: 5-8 and labels: names, degrees (counted from the roots), fingers or none. A position can carry its own label: 6:5=1. instrument: guitar (default), dropd, dadgad or oud; the oud has no frets, so its positions are semitone places and 3:1.5 is a quarter tone. The learner can play the diagram: a chord is strummed, positions are played as a scale.",
  ].join("\n\n"),
  technicalDiagrams: [
    "For static technical diagrams, use a tikz fenced code block containing one self-contained TeX document. These blocks support physics/free-body diagrams, geometry, circuit schematics (not simulation), commutative diagrams, and analytic function plots.",
    "Every block is compiled independently. Put all required package and library declarations before \\begin{document}, then the diagram, then \\end{document}. The engine supplies the standalone document class: never include \\documentclass or \\documentstyle, and never rely on declarations from another block.",
    "Explicitly load the packages required by the diagram: \\usepackage{tikz}, \\usepackage{circuitikz}, \\usepackage{tikz-cd}, or \\usepackage{pgfplots}. For labels using \\text{...} or aligned equations, also load \\usepackage{amsmath}. Declare needed TikZ libraries with \\usetikzlibrary in the preamble.",
    "Place the tikzpicture, circuitikz, or tikzcd environment directly inside document. Do not wrap the diagram in \\[...\\], $$...$$, or an equation environment. Use $...$ for math in TikZ node labels; tikzcd cells already use math mode.",
    "The bundled PGFPlots version is 1.16. For plots, put \\pgfplotsset{compat=1.16} in the preamble; do not request 1.18 or another newer version.",
    "Write explanations outside the block. Author notation, not raw SVG, JavaScript, or external resources.",
  ].join("\n\n"),
};
export const SOURCE_LIMITS: Record<Language, number> = { smiles: 2 * 1024, abc: 16 * 1024, fretboard: 2 * 1024, tikz: 32 * 1024 };
export const SVG_LIMIT = 2 * 1024 * 1024;
export const TEX_TIMEOUT_MS = 10_000;
export const TEX_QUEUE_LIMIT = 16;
export const CACHE_ENTRIES = 32;
export const CACHE_BYTES = 8 * 1024 * 1024;

export function parseSettings(value: unknown): Settings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Rich code blocks settings.");
  const record = value as Record<string, unknown>;
  if (record.version !== 1) throw new Error("Unsupported Rich code blocks settings version; the saved file has not been changed.");
  if (Object.keys(record).some(key => !["version", "revision", "inkColor", ...FAMILIES].includes(key))) throw new Error("Unknown Rich code blocks settings fields.");
  if (!Number.isSafeInteger(record.revision) || (record.revision as number) < 0 || FAMILIES.some(key => typeof record[key] !== "boolean")) {
    throw new Error("Invalid Rich code blocks settings.");
  }
  // Legacy v1 inkColor is accepted above but deliberately omitted: theme Text
  // now owns neutral ink. Reads never rewrite disk; normal saves drop the key.
  return { version: 1, revision: record.revision as number, chemicalStructures: record.chemicalStructures as boolean,
    musicalNotation: record.musicalNotation as boolean, technicalDiagrams: record.technicalDiagrams as boolean };
}

export function parseChange(value: unknown): { family: Family; enabled: boolean } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("A family and boolean enabled value are required.");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || !FAMILIES.includes(record.family as Family) || typeof record.enabled !== "boolean") {
    throw new Error("A known family and boolean enabled value are required.");
  }
  return { family: record.family as Family, enabled: record.enabled };
}

export function checkSource(language: Language, source: string): void {
  if (new TextEncoder().encode(source).byteLength > SOURCE_LIMITS[language]) throw new Error(`${language} source exceeds the ${SOURCE_LIMITS[language] / 1024} KiB limit.`);
  if (!source.trim()) throw new Error(`Empty ${language} source.`);
}

export function checkSvgSize(svg: string): void {
  if (new TextEncoder().encode(svg).byteLength > SVG_LIMIT) throw new Error("Rendered SVG exceeds the 2 MiB limit.");
}
