/** Retry missing runner workflow tests. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as { load(source: string): unknown };

type Step = {
	if?: string;
	run?: string;
	uses?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
};

type Job = {
	if?: string;
	"runs-on"?: string;
	"timeout-minutes"?: number;
	permissions?: Record<string, string>;
	steps: Step[];
};

type RetryWorkflow = {
	name?: string;
	on?: unknown;
	permissions?: Record<string, string>;
	concurrency?: { group?: string; "cancel-in-progress"?: boolean };
	jobs: Record<string, Job>;
};

function readRetryWorkflow(): { raw: string; parsed: RetryWorkflow } {
	const raw = readFileSync(new URL("../.github/workflows/retry-missing-runner.yml", import.meta.url), "utf8");
	return { raw, parsed: yaml.load(raw) as RetryWorkflow };
}

describe("retry missing runner workflow", () => {
	// plan 053 part 1: name is Retry missing runner, on workflow_run for [CI, Fork release] completed, concurrency per run id without cancelling
	it("triggers on completed CI and Fork release workflow_run with per-run concurrency", () => {
		const { parsed } = readRetryWorkflow();
		assert.equal(parsed.name, "Retry missing runner");
		assert.deepEqual(parsed.on, {
			workflow_run: { workflows: ["CI", "Fork release"], types: ["completed"] },
		});
		assert.equal(parsed.concurrency?.["cancel-in-progress"], false);
		assert.ok(parsed.concurrency?.group?.includes("github.event.workflow_run.id"));
	});

	// plan 053 part 1: single job on ubuntu-24.04, timeout-minutes 350, repo jbps24/learnharness, conclusion failure, triggering_actor != github-actions[bot]
	it("gates a single ubuntu-24.04 job on fork failure not triggered by github-actions[bot]", () => {
		const { parsed } = readRetryWorkflow();
		const jobs = Object.values(parsed.jobs);
		assert.equal(jobs.length, 1);
		const job = jobs[0]!;
		assert.equal(job["runs-on"], "ubuntu-24.04");
		assert.equal(job["timeout-minutes"], 350);
		assert.ok(job.if);
		assert.ok(job.if.includes("jbps24/learnharness"));
		assert.ok(job.if.includes("conclusion == 'failure'"));
		assert.ok(job.if.includes("triggering_actor.login"));
		assert.ok(job.if.includes("github-actions[bot]"));
	});

	// plan 053 part 1: exact permissions actions: write, checks: read, contents: read
	it("grants exact permissions actions: write, checks: read, contents: read", () => {
		const { parsed } = readRetryWorkflow();
		const job = Object.values(parsed.jobs)[0]!;
		const perms = job.permissions ?? parsed.permissions;
		assert.deepEqual(perms, {
			actions: "write",
			checks: "read",
			contents: "read",
		});
	});

	// plan 053 part 1: checks out default branch only, never failed run ref, runs node scripts/retry-missing-runner.mjs, no npm ci
	it("checks out the default branch without a foreign ref, runs the script, and skips npm ci", () => {
		const { raw, parsed } = readRetryWorkflow();
		const job = Object.values(parsed.jobs)[0]!;
		const checkouts = job.steps.filter(step => step.uses?.startsWith("actions/checkout@"));
		assert.equal(checkouts.length, 1);
		assert.equal(checkouts[0]!.with?.ref, undefined);
		assert.equal(checkouts[0]!.with?.repository, undefined);

		const runStep = job.steps.find(step => step.run?.includes("scripts/retry-missing-runner.mjs"));
		assert.ok(runStep?.run);
		assert.equal(raw.includes("npm ci"), false);
	});
});
