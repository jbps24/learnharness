import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { it } from "node:test";

const require = createRequire(import.meta.url);
const { load } = require("js-yaml");

function loadCiWorkflow(): { on?: Record<string, unknown> } {
	const raw = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
	return load(raw) as { on?: Record<string, unknown> };
}

// plan 041 part 1: ci.yml's `on` keys are exactly `push` and `workflow_dispatch`; no `pull_request` or `pull_request_target`
it("triggers CI only on push and workflow_dispatch without pull_request triggers", () => {
	const { on } = loadCiWorkflow();
	assert.ok(on && typeof on === "object");
	assert.equal("pull_request" in on, false);
	assert.equal("pull_request_target" in on, false);
	assert.deepEqual(Object.keys(on).sort(), ["push", "workflow_dispatch"]);
});

// plan 041 part 1: `on.push` is `{ branches: ["main"] }` (no `tags`, no `branches-ignore`)
it("triggers push CI only on main with no tags or branches-ignore", () => {
	const { on } = loadCiWorkflow();
	assert.ok(on && typeof on === "object");
	assert.deepEqual(on.push, { branches: ["main"] });
});
