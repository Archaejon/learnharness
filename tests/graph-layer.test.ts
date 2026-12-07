import assert from "node:assert/strict";
import { test } from "node:test";
import { augmentGraph, sanitizeGraphLayer, sanitizeLayerToggles, seedLayerPositions, layerNodeId } from "../src/core/graph-layer.ts";
import { sanitizeRenderSettings } from "../src/core/render-settings.ts";
import type { GraphSnapshot } from "../src/core/contracts/graph.ts";

const prop = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: "", provenance: [] });
const base: GraphSnapshot = {
	nodes: [prop("n_a"), prop("n_b"), prop("n_c")], propositions: [prop("n_a"), prop("n_b"), prop("n_c")],
	edges: [{ from: "n_a", to: "n_b" }], logicalEdges: [{ from: "n_a", to: "n_b" }], impLinks: [], chains: [],
	sessions: { chat_1: "Lesson 1", chat_2: "Lesson 2" }, fileSources: {},
	nodeSessions: { n_a: ["chat_1"], n_b: ["chat_1", "chat_2"], n_c: ["chat_x"] },
	clusters: [{ id: "region:course:c1", label: "Course", members: ["n_a", "n_b", "n_c"] }],
	positions: { n_a: { x: 0, y: 0 }, n_b: { x: 40, y: 0 }, n_c: { x: 0, y: 40 } },
};
const layer = sanitizeGraphLayer({
	id: "courses", sessions: { chat_1: "shaky", chat_2: "known" },
	nodes: [
		{ id: "u1", label: " Unit  one ", state: "before", region: { id: "course:c1", label: "Course" } },
		{ id: "u2", label: "Unit two", state: "next", region: { id: "course:c1", label: "Course" }, after: ["u1"], href: "/plugins/courses/home", hrefLabel: "Open" },
		{ id: "u3", label: "Unit three", state: "ahead", region: { id: "course:c2", label: "Other" }, after: ["u2"], href: "https://example.com" },
		{ id: "u4", label: "Four", state: "ahead", region: { id: "course:c2", label: "Other" } },
		{ id: "u5", label: "Five", state: "ahead", region: { id: "course:c2", label: "Other" } },
		{ id: "x1", label: "Far topic", state: "beyond", after: ["u2"] },
	],
	actions: [{ plugin: "courses", operation: "suggest-beyond", label: "Look beyond" }],
});

test("graph layer: validation keeps in-app links only and refuses malformed layers", () => {
	assert.equal(layer.nodes[0]!.label, "Unit one");
	assert.equal(layer.nodes[1]!.href, "/plugins/courses/home");
	assert.equal(layer.nodes[2]!.href, undefined, "an outside URL is dropped");
	assert.throws(() => sanitizeGraphLayer({ id: "a b" }), /layer id/);
	assert.throws(() => sanitizeGraphLayer({ id: "a", nodes: [{ id: "n", label: "L", state: "mastered" }] }), /state/);
	assert.throws(() => sanitizeGraphLayer({ id: "a", nodes: [{ id: "n", label: "L", state: "known" }, { id: "n", label: "M", state: "known" }] }), /Duplicate/);
	assert.throws(() => sanitizeGraphLayer({ id: "a", sessions: { chat: "secure" } }), /known or shaky/);
	assert.deepEqual(sanitizeLayerToggles({ known: true, ahead: "yes" }), { known: true, ahead: false, beyond: false });
	assert.deepEqual(sanitizeRenderSettings({}).layers, { known: false, ahead: false, beyond: false }, "off by default");
	assert.deepEqual(sanitizeRenderSettings({ layers: { beyond: true } }).layers, { known: false, ahead: false, beyond: true });
});

test("graph layer: every switch off returns the base snapshot itself", () => {
	const off = augmentGraph(base, [layer], { known: false, ahead: false, beyond: false });
	assert.equal(off.snapshot, base);
	assert.equal(off.states.size, 0);
	assert.equal(augmentGraph(base, [], { known: true, ahead: true, beyond: true }).snapshot, base);
});

test("graph layer: switches add their own dots, arrows, regions and proposition states", () => {
	const known = augmentGraph(base, [layer], { known: true, ahead: false, beyond: false });
	assert.deepEqual([...known.states], [["n_b", "known"], ["ln_courses_u1", "before"]], "secure in a later lesson wins; shaky needs its own switch");
	assert.deepEqual(known.snapshot.nodes.map((n) => n.id), ["n_a", "n_b", "n_c", "ln_courses_u1"]);
	assert.equal(known.snapshot.propositions, base.propositions, "stored truth is untouched");
	assert.deepEqual(known.snapshot.edges, base.edges, "no arrow to a dot that is switched off");

	const all = augmentGraph(base, [layer], { known: true, ahead: true, beyond: true });
	assert.equal(all.states.get("n_a"), "shaky");
	assert.equal(all.states.has("n_c"), false, "a session the layer does not speak of keeps the base look");
	assert.deepEqual(all.snapshot.edges.slice(1), [
		{ from: "ln_courses_u1", to: "ln_courses_u2" }, { from: "ln_courses_u2", to: "ln_courses_u3" }, { from: "ln_courses_u2", to: "ln_courses_x1" },
	]);
	assert.deepEqual(all.snapshot.clusters, [
		{ id: "region:course:c1", label: "Course", members: ["ln_courses_u1", "ln_courses_u2", "n_a", "n_b", "n_c"] },
		{ id: "region:course:c2", label: "Other", members: ["ln_courses_u3", "ln_courses_u4", "ln_courses_u5"] },
	]);
	assert.equal(all.dots.get(layerNodeId("courses", "u2"))!.hrefLabel, "Open");
	assert.equal(base.clusters[0]!.members.length, 3, "the base snapshot is not mutated");
});

test("graph layer: a lesson dot is tied to where its session's reasoning starts", () => {
	const lessons = sanitizeGraphLayer({ id: "courses", nodes: [
		{ id: "l1", label: "Lesson one", state: "known", sessions: ["chat_1"] },
		{ id: "l2", label: "Lesson two", state: "next", sessions: ["chat_none"] },
	] });
	const tied = augmentGraph(base, [lessons], { known: true, ahead: true, beyond: false });
	// chat_1 taught n_a and n_b, and n_a leads to n_b: the tie goes to n_a alone.
	assert.deepEqual(tied.snapshot.edges.slice(1), [{ from: "ln_courses_l1", to: "n_a" }]);
	assert.deepEqual(tied.snapshot.logicalEdges, base.logicalEdges, "ties are drawn, never treated as reasoning");
	assert.throws(() => sanitizeGraphLayer({ id: "a", nodes: [{ id: "n", label: "L", state: "known", sessions: ["../x"] }] }), /sessions/);
	assert.equal(sanitizeGraphLayer({ id: "a", actions: [{ plugin: "p", operation: "o", label: "Go", toggle: "ahead" }] }).actions[0]!.toggle, "ahead");
});

test("graph layer: dots are seeded outside the taught part of their region, deterministically", () => {
	const all = augmentGraph(base, [layer], { known: true, ahead: true, beyond: true });
	const seed = () => { const p = new Map(Object.entries(base.positions!)); seedLayerPositions(all.snapshot, all.dots, p); return p; };
	const a = seed(), b = seed();
	assert.deepEqual([...a], [...b]);
	assert.equal(a.size, 9);
	const centre = { x: 40 / 3, y: 40 / 3 };
	const far = (id: string) => Math.hypot(a.get(id)!.x - centre.x, a.get(id)!.y - centre.y);
	assert.ok(far("ln_courses_u1") > 30 && far("ln_courses_u1") < 120, "beside its own region");
	assert.ok(far("ln_courses_u3") > 150, "a region with nothing taught sits apart");
	assert.ok(Math.hypot(a.get("ln_courses_u3")!.x - a.get("ln_courses_u4")!.x, a.get("ln_courses_u3")!.y - a.get("ln_courses_u4")!.y) < 80, "and stays together");
	// An empty graph: the dots alone still get distinct places.
	const lone = new Map<string, { x: number; y: number }>();
	seedLayerPositions(all.snapshot, all.dots, lone);
	assert.equal(new Set([...lone.values()].map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)).size, 6);
});
