/** Fork release workflow + packaging publish configuration tests. */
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
	needs?: string | string[];
	"runs-on"?: string;
	permissions?: Record<string, string>;
	strategy?: {
		"fail-fast"?: boolean;
		matrix?: { include?: { os: string; platform: string; builder_args: string }[] };
	};
	steps: Step[];
};

type ForkWorkflow = {
	name?: string;
	on?: unknown;
	permissions?: Record<string, string>;
	concurrency?: { group?: string; "cancel-in-progress"?: boolean };
	env?: Record<string, string>;
	jobs: Record<string, Job>;
};

function readForkWorkflow(): { raw: string; parsed: ForkWorkflow } {
	const raw = readFileSync(new URL("../.github/workflows/fork-release.yml", import.meta.url), "utf8");
	return { raw, parsed: yaml.load(raw) as ForkWorkflow };
}

describe("fork release workflow", () => {
	// plan 041 part 2: on equals workflow_run { workflows: [CI], types: [completed], branches: [main] } and concurrency.cancel-in-progress is false
	it("triggers on completed CI workflow_run on main with fork-release concurrency", () => {
		const { parsed } = readForkWorkflow();
		assert.deepEqual(parsed.on, {
			workflow_run: { workflows: ["CI"], types: ["completed"], branches: ["main"] },
		});
		assert.equal(parsed.concurrency?.group, "fork-release");
		assert.equal(parsed.concurrency?.["cancel-in-progress"], false);
	});

	// plan 041 part 2: draft job if contains repo, conclusion == 'success', and event == 'push'
	it("gates draft job on jbps24/learnharness, successful conclusion, and push event", () => {
		const { parsed } = readForkWorkflow();
		const draft = parsed.jobs.draft;
		assert.ok(draft?.if);
		assert.ok(draft.if.includes("jbps24/learnharness"));
		assert.ok(draft.if.includes("conclusion == 'success'"));
		assert.ok(draft.if.includes("event == 'push'"));
	});

	// plan 041 part 2: every checkout uses ref: ${{ github.event.workflow_run.head_sha }}
	it("checks out the triggering workflow_run head_sha in every checkout step", () => {
		const { parsed } = readForkWorkflow();
		let checkoutCount = 0;
		for (const job of Object.values(parsed.jobs)) {
			for (const step of job.steps) {
				if (step.uses?.startsWith("actions/checkout@")) {
					checkoutCount += 1;
					assert.equal(step.with?.ref, "${{ github.event.workflow_run.head_sha }}");
				}
			}
		}
		assert.ok(checkoutCount >= 2);
	});

	// plan 041 part 2: every uses is actions/checkout@v7, actions/setup-node@v7 (node-version "26"), or maxim-lobanov/setup-xcode@v1
	it("uses only approved action versions and Node 26", () => {
		const { parsed } = readForkWorkflow();
		const allowed = new Set(["actions/checkout@v7", "actions/setup-node@v7", "maxim-lobanov/setup-xcode@v1"]);
		for (const job of Object.values(parsed.jobs)) {
			for (const step of job.steps) {
				if (!step.uses) continue;
				assert.ok(allowed.has(step.uses), `unexpected action: ${step.uses}`);
				if (step.uses === "actions/setup-node@v7") {
					assert.equal(step.with?.["node-version"], "26");
				}
			}
		}
	});

	// plan 041 part 2: fork-release.yml text contains no secrets.
	it("contains no secrets references", () => {
		const { raw } = readForkWorkflow();
		assert.equal(raw.includes("secrets."), false);
	});

	// plan 041 part 2: package matrix mac-arm64 and linux-x64; version set and plugins:setup before build; --publish always, -c.mac.notarize=false, CSC_IDENTITY_AUTO_DISCOVERY "false"
	it("packages mac-arm64 and linux-x64 with version set and plugins setup before build and unsigned electron-builder publish", () => {
		const { parsed } = readForkWorkflow();
		const pkg = parsed.jobs.package;
		assert.ok(pkg);
		const platforms = (pkg.strategy?.matrix?.include ?? []).map(entry => entry.platform);
		assert.deepEqual(platforms, ["mac-arm64", "linux-x64"]);

		const pluginsIndex = pkg.steps.findIndex(step => step.run?.includes("npm run plugins:setup"));
		const setVersionIndex = pkg.steps.findIndex(step => step.run?.includes("npm pkg set version="));
		const buildIndex = pkg.steps.findIndex(step => step.run?.includes("npm run build"));
		assert.ok(pluginsIndex >= 0);
		assert.ok(setVersionIndex >= 0);
		assert.ok(buildIndex >= 0);
		assert.ok(pluginsIndex < buildIndex);
		assert.ok(setVersionIndex < buildIndex);

		const builderStep = pkg.steps.find(step => step.run?.includes("electron-builder"));
		assert.ok(builderStep?.run);
		assert.ok(builderStep.run.includes("--publish always"));
		assert.ok(builderStep.run.includes("-c.mac.notarize=false"));
		assert.equal(builderStep.env?.CSC_IDENTITY_AUTO_DISCOVERY, "false");
	});

	// Owner 2026-12-06: without a signing identity electron-builder left the Mac bundle with only Electron's
	// linker stub signature, so downloads showed "damaged" and the self-updater's codesign check refused them.
	// Fork builds are ad-hoc signed; hardened runtime is off (with it, dyld refuses the ad-hoc Electron framework).
	it("ad-hoc signs the Mac app without hardened runtime and verifies the signature before publishing", () => {
		const { parsed } = readForkWorkflow();
		const pkg = parsed.jobs.package;
		assert.ok(pkg);
		const builderIndex = pkg.steps.findIndex(step => step.run?.includes("electron-builder"));
		const builderRun = pkg.steps[builderIndex]?.run ?? "";
		assert.ok(builderRun.includes("-c.mac.identity=-"));
		assert.ok(builderRun.includes("-c.mac.hardenedRuntime=false"));

		const verifyIndex = pkg.steps.findIndex(step => step.run?.includes("codesign --verify --deep --strict"));
		assert.ok(verifyIndex > builderIndex, "the signature check runs after electron-builder");
		const verify = pkg.steps[verifyIndex]!;
		assert.equal(verify.if, "runner.os == 'macOS'");
		assert.ok(verify.run!.includes("dist/mac-arm64/LearnHarness.app"));
	});

	// plan 041 part 2: publish needs draft and package, and its run text names fork-mac.yml and fork-linux.yml.
	// Owner 2026-12-06: fork builds are full releases marked Latest, never prereleases.
	it("publishes a full release marked Latest only after draft and package and verifies all required assets and feeds", () => {
		const { parsed } = readForkWorkflow();
		const publish = parsed.jobs.publish;
		assert.ok(publish);
		assert.deepEqual(publish.needs, ["draft", "package"]);
		const combinedRun = publish.steps.map(step => step.run ?? "").join("\n");
		assert.ok(combinedRun.includes("fork-mac.yml"));
		assert.ok(combinedRun.includes("fork-linux.yml"));
		assert.ok(combinedRun.includes("--draft=false --prerelease=false --latest"));
	});

	// Owner 2026-12-06: no step of the fork release marks a release as a prerelease.
	it("never creates or publishes a prerelease", () => {
		const { parsed } = readForkWorkflow();
		const runs = Object.values(parsed.jobs).flatMap(job => job.steps.map(step => step.run ?? ""));
		for (const run of runs) assert.doesNotMatch(run, /--prerelease(?!=false)/);
	});
});

describe("fork release config", () => {
	// plan 041 part 2: electron-builder.yml publish[0] deep-equals {provider:"github", owner:"jbps24", repo:"learnharness", channel:"fork", releaseType:"draft"}
	it("electron-builder.yml publishes to the jbps24/learnharness fork channel as draft", () => {
		const config = yaml.load(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8")) as {
			publish: unknown[];
		};
		assert.deepEqual(config.publish[0], {
			provider: "github",
			owner: "jbps24",
			repo: "learnharness",
			channel: "fork",
			releaseType: "draft",
		});
	});

	// plan 041 part 2: release.yml on.push.tags deep-equals ["v*", "!v*-fork.*"]
	it("release.yml excludes fork tags from upstream tag releases", () => {
		const release = yaml.load(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")) as {
			on: { push: { tags: string[] } };
		};
		assert.deepEqual(release.on.push.tags, ["v*", "!v*-fork.*"]);
	});
});
