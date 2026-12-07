/**
 * GET /api/graph/layers — the learner layers plugins have set (what the learner
 * knows, has yet to learn, or has not planned), for the graph view to overlay
 * when its layer switches are on. See src/core/graph-layer.ts.
 */
import { readGraphLayers } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ layers: readGraphLayers() }, { headers: { "Cache-Control": "no-store" } });
}
