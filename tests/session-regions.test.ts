/** Sessions that share a region (a course's lessons) cluster as one region. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";
import { attachImpToCommunities, birthSessionPartition, regionClusterId, sessionGrouping } from "../src/core/session-clusters.ts";

const node = (id: string, chatId: string): GraphNode => ({ id, provenance: [{ chatId }] } as unknown as GraphNode);

describe("shared session regions", () => {
	const nodes = [node("a", "lesson1"), node("b", "lesson1"), node("c", "lesson2"), node("d", "origin"), node("e", "other")];
	const region = { id: "course:1", label: "Biblical Hebrew" };
	const grouping = sessionGrouping([{ id: "lesson1", region }, { id: "lesson2", region }, { id: "origin", region }, { id: "other" }]);

	it("keeps every session apart without regions", () => {
		assert.deepEqual(birthSessionPartition(nodes).map((c) => [c.id, c.members]), [["lesson1", ["a", "b"]], ["lesson2", ["c"]], ["origin", ["d"]], ["other", ["e"]]]);
	});
	it("merges the sessions of one region and labels it", () => {
		const id = regionClusterId("course:1");
		assert.deepEqual(birthSessionPartition(nodes, grouping.groupOf).map((c) => [c.id, c.members]), [[id, ["a", "b", "c", "d"]], ["other", ["e"]]]);
		assert.equal(grouping.labels.get(id), "Biblical Hebrew");
	});
	it("places an implication among its premises' shared region", () => {
		const communities = birthSessionPartition(nodes, grouping.groupOf);
		const chain = { id: "arg_1", premises: ["a", "c"], conclusion: "d", provenance: [{ chatId: "lesson2" }] } as unknown as GraphChain;
		attachImpToCommunities(communities, nodes, [chain], grouping.groupOf);
		assert.ok(communities[0]!.members.includes("arg_1"));
	});
});
