import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";
import type { ModelCatalogRefreshOutcome, ModelCatalogRefreshResponse } from "../src/core/contracts/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-models-route-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];

const cfgPath = path.join(scratch, "agy-cfg.json");
const fakeAgy = path.join(scratch, "agy");
fs.writeFileSync(
	fakeAgy,
	`#!/usr/bin/env node
const fs = require("node:fs");
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(cfgPath)}, "utf8"));
if (cfg.marker) fs.writeFileSync(cfg.marker, "ran");
if (cfg.fail) process.exit(1);
process.stdout.write(cfg.stdout);
`,
	{ mode: 0o755 },
);
process.env.LH_AGY_BINARY = fakeAgy;

after(() => {
	delete process.env.LH_AGY_BINARY;
	delete process.env.OPENAI_API_KEY;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { POST } = await import("../app/api/models/route.ts");
const { agyModelsState } = await import("../src/agent/antigravity/models-discovery.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const row = {
	id: "test-route-model",
	name: "Test route model",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	input: ["text"],
	reasoning: true,
	thinkingLevelMap: { minimal: null, high: "high" },
	cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 0 },
	contextWindow: 120_000,
	maxTokens: 12_000,
};

type PiState = "no-providers" | "updated" | "unchanged" | "failed";
type AgyState = "disabled" | "updated" | "unchanged" | "failed";

// plan 058 part 2: POST /api/models runs refreshModelCatalog and refreshAntigravityModels in parallel
test("POST /api/models runs pi and agy refreshes in parallel", async (t) => {
	const markerPath = path.join(scratch, "agy-started");
	fs.rmSync(markerPath, { force: true });
	process.env.OPENAI_API_KEY = "synthetic-openai-test-key";
	writeSettings({ version: 1, antigravity: { enabled: true } });
	fs.writeFileSync(cfgPath, JSON.stringify({ fail: false, marker: markerPath, stdout: "parallel-agy-low\tParallel Agy (low)\n" }));

	t.mock.method(globalThis, "fetch", async () => {
		// Wait for agy CLI to have started while the pi fetch is still in flight.
		const deadline = Date.now() + 5_000;
		while (!fs.existsSync(markerPath)) {
			if (Date.now() > deadline) throw new Error("refreshAntigravityModels did not run in parallel with refreshModelCatalog");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		return Response.json([]);
	});

	const res = await POST();
	assert.equal(res.status, 200);
	const body = (await res.json()) as ModelCatalogRefreshResponse;
	assert.equal(body.outcome, "updated");
});

const CASES: readonly {
	pi: PiState;
	agy: AgyState;
	status: 200 | 502;
	outcome?: ModelCatalogRefreshOutcome;
	rule: string;
}[] = [
	// plan 058 part 2: both sources unused (pi "no-providers", agy "disabled") -> "no-providers", status 200
	{ pi: "no-providers", agy: "disabled", status: 200, outcome: "no-providers", rule: "both sources unused" },
	// plan 058 part 2: pi "no-providers", agy "updated" -> any used source "updated" -> "updated", status 200
	{ pi: "no-providers", agy: "updated", status: 200, outcome: "updated", rule: "pi unused, agy updated" },
	// plan 058 part 2: pi "no-providers", agy "unchanged" -> otherwise -> "unchanged", status 200
	{ pi: "no-providers", agy: "unchanged", status: 200, outcome: "unchanged", rule: "pi unused, agy unchanged" },
	// plan 058 part 2: pi "no-providers", agy "failed" -> every used source failed -> status 502
	{ pi: "no-providers", agy: "failed", status: 502, rule: "pi unused, agy failed" },
	// plan 058 part 2: pi "updated", agy "disabled" -> any used source "updated" -> "updated", status 200
	{ pi: "updated", agy: "disabled", status: 200, outcome: "updated", rule: "pi updated, agy disabled" },
	// plan 058 part 2: pi "updated", agy "updated" -> any used source "updated" -> "updated", status 200
	{ pi: "updated", agy: "updated", status: 200, outcome: "updated", rule: "both updated" },
	// plan 058 part 2: pi "updated", agy "unchanged" -> any used source "updated" -> "updated", status 200
	{ pi: "updated", agy: "unchanged", status: 200, outcome: "updated", rule: "pi updated, agy unchanged" },
	// plan 058 part 2: pi "updated", agy "failed" -> any used source "updated" -> "updated", status 200
	{ pi: "updated", agy: "failed", status: 200, outcome: "updated", rule: "pi updated, agy failed" },
	// plan 058 part 2: pi "unchanged", agy "disabled" -> otherwise -> "unchanged", status 200
	{ pi: "unchanged", agy: "disabled", status: 200, outcome: "unchanged", rule: "pi unchanged, agy disabled" },
	// plan 058 part 2: pi "unchanged", agy "updated" -> any used source "updated" -> "updated", status 200
	{ pi: "unchanged", agy: "updated", status: 200, outcome: "updated", rule: "pi unchanged, agy updated" },
	// plan 058 part 2: pi "unchanged", agy "unchanged" -> otherwise -> "unchanged", status 200
	{ pi: "unchanged", agy: "unchanged", status: 200, outcome: "unchanged", rule: "both unchanged" },
	// plan 058 part 2: pi "unchanged", agy "failed" -> otherwise -> "unchanged", status 200
	{ pi: "unchanged", agy: "failed", status: 200, outcome: "unchanged", rule: "pi unchanged, agy failed" },
	// plan 058 part 2: pi rejection counts as "failed", agy "disabled" -> every used source failed -> status 502
	{ pi: "failed", agy: "disabled", status: 502, rule: "pi failed, agy disabled" },
	// plan 058 part 2: pi rejection counts as "failed", agy "updated" -> any used source "updated" -> "updated", status 200
	{ pi: "failed", agy: "updated", status: 200, outcome: "updated", rule: "pi failed, agy updated" },
	// plan 058 part 2: pi rejection counts as "failed", agy "unchanged" -> otherwise -> "unchanged", status 200
	{ pi: "failed", agy: "unchanged", status: 200, outcome: "unchanged", rule: "pi failed, agy unchanged" },
	// plan 058 part 2: pi rejection counts as "failed", agy "failed" -> every used source failed -> status 502
	{ pi: "failed", agy: "failed", status: 502, rule: "both failed" },
];

test("POST /api/models combined outcome table", async (t) => {
	let piSeq = 0;
	let agySeq = 0;
	let lastAgy = { id: "seed-agy", name: "Seed Agy" };
	agyModelsState().families = [[lastAgy.id, lastAgy.name, ["low"]]];

	let nextFetch: () => Response = () => Response.json([]);
	t.mock.method(globalThis, "fetch", async () => nextFetch());

	for (const c of CASES) {
		await t.test(`${c.pi} + ${c.agy} (${c.rule})`, async () => {
			if (c.pi === "no-providers") {
				delete process.env.OPENAI_API_KEY;
			} else {
				process.env.OPENAI_API_KEY = "synthetic-openai-test-key";
				if (c.pi === "unchanged") nextFetch = () => Response.json([]);
				else if (c.pi === "updated") nextFetch = () => Response.json([{ ...row, id: `test-route-${++piSeq}` }]);
				else nextFetch = () => new Response(null, { status: 503 });
			}

			if (c.agy === "disabled") {
				writeSettings({ version: 1, antigravity: { enabled: false } });
			} else {
				writeSettings({ version: 1, antigravity: { enabled: true } });
				if (c.agy === "failed") {
					fs.writeFileSync(cfgPath, JSON.stringify({ fail: true, stdout: "" }));
				} else if (c.agy === "unchanged") {
					fs.writeFileSync(cfgPath, JSON.stringify({ fail: false, stdout: `${lastAgy.id}-low\t${lastAgy.name} (low)\n` }));
				} else {
					lastAgy = { id: `test-agy-${++agySeq}`, name: `Test Agy ${agySeq}` };
					fs.writeFileSync(cfgPath, JSON.stringify({ fail: false, stdout: `${lastAgy.id}-low\t${lastAgy.name} (low)\n` }));
				}
			}

			const res = await POST();
			assert.equal(res.status, c.status);
			assert.equal(res.headers.get("cache-control"), "no-store");
			if (c.status === 502) {
				assert.deepEqual(await res.json(), { error: "Model catalog refresh failed" });
			} else {
				const body = (await res.json()) as ModelCatalogRefreshResponse;
				assert.equal(body.outcome, c.outcome);
				assert.ok(Array.isArray(body.catalog.models));
			}
		});
	}
});
