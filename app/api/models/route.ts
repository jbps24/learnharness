import { modelCatalogHttp, refreshAntigravityModels, refreshConnectionCatalog, refreshModelCatalog } from "@/src/server";
import type { ModelCatalogHttpRefreshResponse, ModelCatalogRefreshOutcome } from "@/src/core";

const headers = { "Cache-Control": "no-store" };

/**
 * The model picker's data (model-control wave): pi-ai's configured-provider
 * catalog as client-safe DTOs — id/name/cost/context/modality plus each
 * model's supported thinking levels. Reads bundled and locally saved
 * metadata; the existing connection catalogs still refresh independently.
 */
export async function GET() {
	// This response already refreshes its catalog readers. Still publish connection
	// status/authority changes, but don't invalidate the read that requested them.
	await refreshConnectionCatalog(undefined, { notifyCatalogReaders: false });
	return Response.json(modelCatalogHttp(), { headers });
}

/** Only this explicit action may contact pi.dev. The API Proxy guards it. */
export async function POST() {
	const [piResult, agyResult] = await Promise.allSettled([refreshModelCatalog(), refreshAntigravityModels()]);
	const pi = piResult.status === "fulfilled" ? piResult.value : "failed";
	const agy = agyResult.status === "fulfilled" ? agyResult.value : "failed";
	const used = [...(pi === "no-providers" ? [] : [pi]), ...(agy === "disabled" ? [] : [agy])];
	let outcome: ModelCatalogRefreshOutcome;
	if (used.length === 0) outcome = "no-providers";
	else if (used.every((state) => state === "failed")) {
		return Response.json({ error: "Model catalog refresh failed" }, { status: 502, headers });
	} else outcome = used.includes("updated") ? "updated" : "unchanged";
	return Response.json({ outcome, catalog: modelCatalogHttp() } satisfies ModelCatalogHttpRefreshResponse, { headers });
}
