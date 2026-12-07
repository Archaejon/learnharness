/**
 * Learner layers: what a plugin knows about the LEARNER, drawn over the graph.
 *
 * The graph itself records objective propositions, never understanding levels
 * (docs/architecture.md). A layer is a separate, plugin-owned overlay: it marks
 * sessions whose propositions the learner holds, and adds outline dots for
 * things the learner knew beforehand, has yet to learn, or has not planned at
 * all. The base graph is untouched; with every toggle off the view is exactly
 * the base view.
 *
 * Pure functions only: sanitizing a layer, and augmenting a snapshot with the
 * layers the viewer switched on.
 */
import type { Cluster, GraphEdge, GraphNode, GraphSnapshot } from "./contracts/graph.ts";

/** How the learner stands to a dot.
 *  known  = taught and secure        before = held before the course began
 *  shaky  = taught, not yet secure   next   = not taught, next in line
 *  ahead  = not taught, planned      beyond = outside every plan */
export type LayerState = "known" | "before" | "shaky" | "next" | "ahead" | "beyond";
export const LAYER_STATES: readonly LayerState[] = ["known", "before", "shaky", "next", "ahead", "beyond"];

/** The three switches the viewer has. All off = the base graph. */
export interface LayerToggles {
	/** What I know: known + before. */
	known: boolean;
	/** What I don't know yet: shaky + next + ahead. */
	ahead: boolean;
	/** What I don't know I don't know: beyond. */
	beyond: boolean;
}
export const DEFAULT_LAYER_TOGGLES: LayerToggles = { known: false, ahead: false, beyond: false };
export const toggleOf = (state: LayerState): keyof LayerToggles =>
	state === "known" || state === "before" ? "known" : state === "beyond" ? "beyond" : "ahead";

export function sanitizeLayerToggles(raw: unknown): LayerToggles {
	const r = (raw ?? {}) as Partial<LayerToggles>;
	return { known: r.known === true, ahead: r.ahead === true, beyond: r.beyond === true };
}

export interface GraphLayerNode {
	/** Unique within the layer: letters, digits, `_` and `-`. */
	id: string;
	label: string;
	/** Shown in the dot's card. */
	detail?: string;
	state: LayerState;
	/** Groups the dot with a session region of the same id (see setSessionRegion). */
	region?: { id: string; label: string };
	/** Ids of dots in this layer that this one follows; drawn as arrows into it. */
	after?: string[];
	/** Sessions this dot stands for (a lesson's). The dot is tied to the
	 *  statements those sessions taught, so it sits among them, not beside them. */
	sessions?: string[];
	/** An in-app path the card links to, e.g. a plugin view. */
	href?: string;
	hrefLabel?: string;
}
/** A button the graph shows while the layer's `beyond` switch is on. */
export interface GraphLayerAction {
	plugin: string;
	operation: string;
	label: string;
	hint?: string;
	/** The switch that shows this button (default: beyond). */
	toggle?: keyof LayerToggles;
}
export interface GraphLayer {
	/** The owner's key: one layer per id; setting it again replaces it. */
	id: string;
	/** Session id → how the learner holds what that session taught. */
	sessions: Record<string, "known" | "shaky">;
	nodes: GraphLayerNode[];
	actions: GraphLayerAction[];
	/** A short line shown while the owner is working on the layer. */
	status?: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const REGION = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_NODES = 4000;
const line = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const block = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Validate a plugin-supplied layer. Throws on a malformed layer: a plugin bug
 *  should be loud, not a silently empty overlay. */
export function sanitizeGraphLayer(raw: unknown): GraphLayer {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("A graph layer must be an object");
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !ID.test(r.id)) throw new Error("Invalid graph layer id");
	const sessions: GraphLayer["sessions"] = Object.create(null);
	if (r.sessions !== undefined) {
		if (!r.sessions || typeof r.sessions !== "object" || Array.isArray(r.sessions)) throw new Error("Layer sessions must be an object");
		for (const [id, state] of Object.entries(r.sessions as Record<string, unknown>)) {
			if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid session id in graph layer");
			if (state !== "known" && state !== "shaky") throw new Error("A layer session is known or shaky");
			sessions[id] = state;
		}
	}
	const nodes: GraphLayerNode[] = [];
	const seen = new Set<string>();
	if (r.nodes !== undefined) {
		if (!Array.isArray(r.nodes)) throw new Error("Layer nodes must be a list");
		if (r.nodes.length > MAX_NODES) throw new Error(`A graph layer holds at most ${MAX_NODES} nodes`);
		for (const entry of r.nodes as unknown[]) {
			if (!entry || typeof entry !== "object") throw new Error("Invalid layer node");
			const n = entry as Record<string, unknown>;
			if (typeof n.id !== "string" || !ID.test(n.id)) throw new Error("Invalid layer node id");
			if (seen.has(n.id)) throw new Error(`Duplicate layer node id: ${n.id}`);
			seen.add(n.id);
			const label = line(n.label, 120);
			if (!label) throw new Error("A layer node needs a label");
			if (!LAYER_STATES.includes(n.state as LayerState)) throw new Error("Invalid layer node state");
			const node: GraphLayerNode = { id: n.id, label, state: n.state as LayerState };
			const detail = block(n.detail, 2000);
			if (detail) node.detail = detail;
			if (n.region !== undefined && n.region !== null) {
				const region = n.region as Record<string, unknown>;
				const regionLabel = line(region.label, 120);
				if (typeof region.id !== "string" || !REGION.test(region.id) || !regionLabel) throw new Error("Invalid layer node region");
				node.region = { id: region.id, label: regionLabel };
			}
			if (n.after !== undefined) {
				if (!Array.isArray(n.after) || n.after.some((a) => typeof a !== "string" || !ID.test(a))) throw new Error("Invalid layer node order");
				node.after = [...new Set(n.after as string[])].slice(0, 16);
			}
			if (n.sessions !== undefined) {
				if (!Array.isArray(n.sessions) || n.sessions.some((a) => typeof a !== "string" || !/^[A-Za-z0-9_-]+$/.test(a))) throw new Error("Invalid layer node sessions");
				node.sessions = [...new Set(n.sessions as string[])].slice(0, 8);
			}
			// In-app paths only: never a scheme, host or protocol-relative URL.
			if (typeof n.href === "string" && /^\/(?!\/)[A-Za-z0-9_\-./?=&%]*$/.test(n.href)) {
				node.href = n.href;
				const hrefLabel = line(n.hrefLabel, 40);
				if (hrefLabel) node.hrefLabel = hrefLabel;
			}
			nodes.push(node);
		}
	}
	const actions: GraphLayerAction[] = [];
	if (r.actions !== undefined) {
		if (!Array.isArray(r.actions)) throw new Error("Layer actions must be a list");
		for (const entry of (r.actions as unknown[]).slice(0, 4)) {
			const a = (entry ?? {}) as Record<string, unknown>;
			const label = line(a.label, 40);
			if (typeof a.plugin !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(a.plugin) || typeof a.operation !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(a.operation) || !label) throw new Error("Invalid layer action");
			const hint = line(a.hint, 200);
			const toggle = a.toggle === "known" || a.toggle === "ahead" || a.toggle === "beyond" ? a.toggle : undefined;
			actions.push({ plugin: a.plugin, operation: a.operation, label, ...(hint ? { hint } : {}), ...(toggle ? { toggle } : {}) });
		}
	}
	const status = line(r.status, 160);
	return { id: r.id, sessions, nodes, actions, ...(status ? { status } : {}) };
}

/** Canvas ids of layer dots can never collide with proposition (`n_`) or
 *  implication (`arg_`) ids. */
export const layerNodeId = (layerId: string, nodeId: string): string => `ln_${layerId}_${nodeId}`;
export const isLayerNodeId = (id: string): boolean => id.startsWith("ln_");

export interface LayerDot extends GraphLayerNode {
	layerId: string;
	canvasId: string;
}
export interface AugmentedGraph {
	/** The snapshot to lay out and draw. `propositions`, `chains` and the rest
	 *  of the stored truth are the base snapshot's, untouched. */
	snapshot: GraphSnapshot;
	/** Canvas node id → state, for propositions and layer dots alike. */
	states: Map<string, LayerState>;
	/** Canvas id → the layer dot behind it. */
	dots: Map<string, LayerDot>;
}

/** A lesson dot is tied to at most this many of the statements it taught. */
const LESSON_TIES = 6;
const anyOn = (t: LayerToggles) => t.known || t.ahead || t.beyond;

/** Overlay the switched-on parts of the layers on a snapshot. With every
 *  toggle off (or no layers) the SAME snapshot object comes back. */
export function augmentGraph(base: GraphSnapshot, layers: readonly GraphLayer[], toggles: LayerToggles): AugmentedGraph {
	const states = new Map<string, LayerState>();
	const dots = new Map<string, LayerDot>();
	if (!anyOn(toggles) || layers.length === 0) return { snapshot: base, states, dots };

	// Propositions inherit from the sessions that taught them: secure anywhere
	// wins over shaky (a later lesson may have repaired an earlier one).
	const sessionState = new Map<string, "known" | "shaky">();
	for (const layer of layers) {
		for (const [id, state] of Object.entries(layer.sessions)) {
			if (state === "known" || !sessionState.has(id)) sessionState.set(id, state);
		}
	}
	if (sessionState.size > 0) {
		for (const node of base.propositions) {
			let state: "known" | "shaky" | null = null;
			for (const id of base.nodeSessions[node.id] ?? []) {
				const s = sessionState.get(id);
				if (s === "known") { state = "known"; break; }
				if (s === "shaky") state = "shaky";
			}
			if (state && toggles[toggleOf(state)]) states.set(node.id, state);
		}
	}

	const nodes: GraphNode[] = [];
	const edges: GraphEdge[] = [];
	const joined = new Map<string, { label: string; members: string[] }>();
	// Session → the statements it taught that nothing else it taught leads to:
	// where its reasoning starts. A lesson's dot is tied to those, and the
	// stored chains carry on from there.
	const taughtBy = new Map<string, string[]>();
	for (const node of base.propositions) for (const id of base.nodeSessions[node.id] ?? []) {
		const list = taughtBy.get(id);
		if (list) list.push(node.id); else taughtBy.set(id, [node.id]);
	}
	const startsOf = (sessionIds: readonly string[]): string[] => {
		const taught = new Set<string>();
		for (const id of sessionIds) for (const node of taughtBy.get(id) ?? []) taught.add(node);
		if (taught.size === 0) return [];
		const led = new Set<string>();
		for (const e of base.logicalEdges) if (taught.has(e.from) && taught.has(e.to) && e.from !== e.to) led.add(e.to);
		const starts = [...taught].filter((id) => !led.has(id));
		return (starts.length > 0 ? starts : [...taught]).slice(0, LESSON_TIES);
	};
	for (const layer of layers) {
		const shown = new Set(layer.nodes.filter((n) => toggles[toggleOf(n.state)]).map((n) => n.id));
		for (const n of layer.nodes) {
			if (!shown.has(n.id)) continue;
			const canvasId = layerNodeId(layer.id, n.id);
			dots.set(canvasId, { ...n, layerId: layer.id, canvasId });
			states.set(canvasId, n.state);
			nodes.push({ id: canvasId, name: n.label, statement: n.detail ?? "", aliases: [], createdAt: "", provenance: [] });
			for (const from of n.after ?? []) if (shown.has(from)) edges.push({ from: layerNodeId(layer.id, from), to: canvasId });
			for (const to of startsOf(n.sessions ?? [])) edges.push({ from: canvasId, to });
			if (n.region) {
				const clusterId = `region:${n.region.id}`;
				const entry = joined.get(clusterId) ?? { label: n.region.label, members: [] };
				entry.members.push(canvasId);
				joined.set(clusterId, entry);
			}
		}
	}
	if (nodes.length === 0) return { snapshot: states.size > 0 ? { ...base } : base, states, dots };

	const clusters: Cluster[] = base.clusters.map((c) => {
		const extra = joined.get(c.id);
		if (!extra) return c;
		joined.delete(c.id);
		return { ...c, members: [...c.members, ...extra.members].sort() };
	});
	// A region nothing was taught in yet still shows, once it has enough dots
	// to read as a region (the same floor the base clusters use).
	for (const [id, entry] of joined) if (entry.members.length >= 3) clusters.push({ id, label: entry.label, members: entry.members.sort() });

	return {
		snapshot: { ...base, nodes: [...base.nodes, ...nodes], edges: [...base.edges, ...edges], clusters },
		states,
		dots,
	};
}

/** Turns of the winding sit this many spacings apart. */
const TURN_GAP = 1.4;
/** Lay dots along a spiral that winds outward from `inner`, one spacing
 *  apart along the path: neighbours in the list are neighbours on the canvas,
 *  so a course's arrows run along the winding without crossing it. */
function wind(ids: readonly string[], cx: number, cy: number, inner: number, turn: number, spacing: number, positions: Map<string, { x: number; y: number }>): void {
	const pitch = (spacing * TURN_GAP) / (2 * Math.PI); // radius gained per radian
	let radius = Math.max(inner, spacing * 0.6), angle = turn;
	for (const id of ids) {
		positions.set(id, { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
		const step = spacing / Math.max(radius, spacing * 0.6);
		angle += step;
		radius += pitch * step;
	}
}
function hashAngle(id: string): number {
	let h = 0x811c9dc5;
	for (let c = 0; c < id.length; c++) { h ^= id.charCodeAt(c); h = (h * 0x01000193) >>> 0; }
	return (h / 0xffffffff) * 2 * Math.PI;
}

/** Resting places for layer dots the positions ledger does not know.
 *  Deterministic: a dot sits in a sunflower ring just outside the taught part
 *  of its region, in layer order, so a course reads outward from what is
 *  known. Regions with nothing taught get their own disc on a ring around the
 *  whole graph. In place on `positions`. */
export function seedLayerPositions(
	snapshot: Pick<GraphSnapshot, "clusters">,
	dots: ReadonlyMap<string, LayerDot>,
	positions: Map<string, { x: number; y: number }>,
	spacing = 30,
): void {
	const missing = [...dots.keys()].filter((id) => !positions.has(id));
	if (missing.length === 0) return;
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const p of positions.values()) {
		if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
	}
	const empty = positions.size === 0;
	const gx = empty ? 0 : (minX + maxX) / 2, gy = empty ? 0 : (minY + maxY) / 2;
	const gRadius = empty ? 0 : Math.hypot(maxX - minX, maxY - minY) / 2;

	const groups = new Map<string, string[]>();
	const grouped = new Set<string>();
	const pending = new Set(missing);
	for (const cluster of snapshot.clusters) {
		const mine = cluster.members.filter((id) => pending.has(id) && !grouped.has(id));
		if (mine.length === 0) continue;
		for (const id of mine) grouped.add(id);
		groups.set(cluster.id, mine);
	}
	const loose = missing.filter((id) => !grouped.has(id));
	if (loose.length > 0) groups.set("", loose);

	// Regions with nothing placed yet take turns around the graph.
	const homeless: Array<{ id: string; ids: string[]; radius: number }> = [];
	for (const [id, ids] of groups) {
		// Keep each group in the order its layer listed the dots.
		const order = new Map([...dots.keys()].map((key, i) => [key, i]));
		ids.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
		const cluster = snapshot.clusters.find((c) => c.id === id);
		const placed = (cluster?.members ?? []).map((m) => positions.get(m)).filter((p): p is { x: number; y: number } => !!p);
		if (placed.length === 0) { homeless.push({ id, ids, radius: spacing * (1 + Math.sqrt((ids.length * TURN_GAP) / Math.PI)) }); continue; }
		let cx = 0, cy = 0;
		for (const p of placed) { cx += p.x; cy += p.y; }
		cx /= placed.length; cy /= placed.length;
		let inner = 0;
		for (const p of placed) inner = Math.max(inner, Math.hypot(p.x - cx, p.y - cy));
		inner += spacing;
		wind(ids, cx, cy, inner, hashAngle(id), spacing, positions);
	}
	if (homeless.length === 0) return;
	const widest = Math.max(...homeless.map((h) => h.radius));
	// Far enough out to clear the taught graph and the rings just added to it,
	// and wide enough that neighbouring discs do not overlap.
	const clearance = gRadius + widest + spacing * 6;
	const ring = Math.max(clearance, homeless.length > 1 ? (widest + spacing) / Math.sin(Math.PI / homeless.length) : 0);
	homeless.forEach((home, k) => {
		const angle = -Math.PI / 2 + (k * 2 * Math.PI) / homeless.length;
		const single = empty && homeless.length === 1;
		const cx = single ? 0 : gx + Math.cos(angle) * ring, cy = single ? 0 : gy + Math.sin(angle) * ring;
		wind(home.ids, cx, cy, 0, hashAngle(home.id), spacing, positions);
	});
}
