/** Learner layers on disk: one JSON file per owner beside the graph's render
 *  settings. Plugin-derived, replaceable data; never part of the graph ledgers. */
import fs from "node:fs";
import path from "node:path";
import { RENDER_SETTINGS_FILE } from "../../config.ts";
import { sanitizeGraphLayer, type GraphLayer } from "../core/graph-layer.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const directory = () => path.join(path.dirname(RENDER_SETTINGS_FILE), "layers");
const fileOf = (id: string) => path.join(directory(), `${id}.json`);

/** Every stored layer; an unreadable or invalid file is skipped, never fatal. */
export function readGraphLayers(): GraphLayer[] {
	let names: string[];
	try { names = fs.readdirSync(directory()).filter((name) => name.endsWith(".json")).sort(); } catch { return []; }
	const layers: GraphLayer[] = [];
	for (const name of names) {
		try {
			const layer = sanitizeGraphLayer(JSON.parse(fs.readFileSync(path.join(directory(), name), "utf-8")));
			if (`${layer.id}.json` === name) layers.push(layer);
		} catch { /* skipped */ }
	}
	return layers;
}

/** Replace the layer with this id, or remove it with null. Invalid layers throw. */
export function writeGraphLayer(id: string, raw: unknown | null): void {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("Invalid graph layer id");
	if (raw === null) { fs.rmSync(fileOf(id), { force: true }); return; }
	const layer = sanitizeGraphLayer({ ...(raw as object), id });
	fs.mkdirSync(directory(), { recursive: true });
	writeFileAtomicSync(fileOf(id), JSON.stringify(layer), { allowInPlaceFallback: true });
}
