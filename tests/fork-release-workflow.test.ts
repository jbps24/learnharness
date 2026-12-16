/** Fork release workflow + packaging publish configuration tests. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as { load(source: string): unknown };

type Step = {
	id?: string;
	name?: string;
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
	outputs?: Record<string, string>;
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
	// plan 053 part 1: on has workflow_run { workflows: [CI], types: [completed], branches: [main] } and workflow_dispatch with required ci_run_id
	it("triggers on completed CI workflow_run on main and workflow_dispatch with required ci_run_id", () => {
		const { parsed } = readForkWorkflow();
		const on = parsed.on as {
			workflow_run?: unknown;
			workflow_dispatch?: { inputs?: { ci_run_id?: { required?: boolean } } };
		};
		assert.deepEqual(on.workflow_run, {
			workflows: ["CI"],
			types: ["completed"],
			branches: ["main"],
		});
		assert.equal(on.workflow_dispatch?.inputs?.ci_run_id?.required, true);
		assert.equal(parsed.concurrency?.group, "fork-release");
		assert.equal(parsed.concurrency?.["cancel-in-progress"], false);
	});

	// plan 053 part 1: draft job if allows workflow_dispatch on jbps24/learnharness and keeps the workflow_run rule
	it("gates draft job on jbps24/learnharness for successful push workflow_run or workflow_dispatch", () => {
		const { parsed } = readForkWorkflow();
		const draft = parsed.jobs.draft;
		assert.ok(draft?.if);
		assert.ok(draft.if.includes("jbps24/learnharness"));
		assert.ok(draft.if.includes("conclusion == 'success'"));
		assert.ok(draft.if.includes("event == 'push'"));
		assert.ok(draft.if.includes("workflow_dispatch"));
	});

	// plan 053 part 1: draft gets actions: read in addition to contents: write
	it("grants draft job contents: write and actions: read permissions", () => {
		const { parsed } = readForkWorkflow();
		assert.deepEqual(parsed.jobs.draft?.permissions, {
			contents: "write",
			actions: "read",
		});
	});

	// plan 053 part 1: draft outputs head_sha and every checkout and the release target use it
	it("checks out draft head_sha output in every checkout step and uses it for the release target", () => {
		const { parsed } = readForkWorkflow();
		const draft = parsed.jobs.draft;
		assert.ok(draft?.outputs?.head_sha);

		let checkoutCount = 0;
		for (const [jobName, job] of Object.entries(parsed.jobs)) {
			for (const step of job.steps) {
				if (step.uses?.startsWith("actions/checkout@")) {
					checkoutCount += 1;
					if (jobName === "draft") {
						assert.match(String(step.with?.ref ?? ""), /^\$\{\{\s*steps\.[^.]+\.outputs\.head_sha\s*\}\}$/);
					} else {
						assert.equal(step.with?.ref, "${{ needs.draft.outputs.head_sha }}");
					}
				}
			}
		}
		assert.ok(checkoutCount >= 2);

		const releaseStep = draft.steps.find(step => step.run?.includes("gh release create"));
		assert.ok(releaseStep);
		const headShaExpr = /\$\{\{\s*steps\.[^.]+\.outputs\.head_sha\s*\}\}/;
		const direct = headShaExpr.test(releaseStep.run ?? "");
		const viaEnv = Object.entries(releaseStep.env ?? {}).some(
			([key, value]) =>
				headShaExpr.test(String(value)) && new RegExp(`\\$\\{?${key}\\b|\\$\\{\\{\\s*env\\.${key}\\s*\\}\\}`).test(releaseStep.run ?? ""),
		);
		assert.ok(direct || viaEnv);
	});

	// plan 053 part 1: first step of draft resolves head_sha from workflow_run or digits-only ci_run_id passed via env
	it("resolves head_sha in the first step of draft from workflow_run or validated ci_run_id via env", () => {
		const { parsed } = readForkWorkflow();
		const firstStep = parsed.jobs.draft?.steps[0];
		assert.ok(firstStep?.run);
		assert.ok(firstStep.env && Object.values(firstStep.env).some(v => v.includes("ci_run_id")));
		assert.equal(/\$\{\{[^}]*ci_run_id[^}]*\}\}/.test(firstStep.run), false);
		assert.ok(firstStep.run.includes("ci.yml"));
		assert.ok(firstStep.run.includes("main"));
		assert.ok(firstStep.run.includes("push"));
		assert.ok(firstStep.run.includes("success"));
		assert.match(firstStep.run, /\[0-9\]\+|\\d\+/);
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

	// plan 041 part 2: version set and plugins:setup before build; --publish always, -c.mac.notarize=false, CSC_IDENTITY_AUTO_DISCOVERY "false"
	// Owner 2026-12-16: hosted Mac runners queue for up to an hour, so GitHub packages Linux only;
	// scripts/fork-release-mac.sh builds the Mac app locally.
	it("packages linux-x64 only, with version set and plugins setup before build and unsigned electron-builder publish", () => {
		const { parsed } = readForkWorkflow();
		const pkg = parsed.jobs.package;
		assert.ok(pkg);
		const platforms = (pkg.strategy?.matrix?.include ?? []).map(entry => entry.platform);
		assert.deepEqual(platforms, ["linux-x64"]);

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

	// Owner 2026-12-16: the workflow leaves the draft unpublished; only the Mac script publishes,
	// so the fork-mac.yml feed never goes live without the Mac app.
	it("never publishes the draft itself", () => {
		const { parsed } = readForkWorkflow();
		assert.deepEqual(Object.keys(parsed.jobs), ["draft", "package"]);
		const runs = Object.values(parsed.jobs).flatMap(job => job.steps.map(step => step.run ?? ""));
		for (const run of runs) assert.doesNotMatch(run, /gh release edit|--draft=false/);
	});

	// Owner 2026-12-06: no step of the fork release marks a release as a prerelease.
	it("never creates or publishes a prerelease", () => {
		const { parsed } = readForkWorkflow();
		const runs = Object.values(parsed.jobs).flatMap(job => job.steps.map(step => step.run ?? ""));
		for (const run of [...runs, readMacScript()]) assert.doesNotMatch(run, /--prerelease(?!=false)/);
	});
});

function readMacScript(): string {
	return readFileSync(new URL("../scripts/fork-release-mac.sh", import.meta.url), "utf8");
}

/** The index of the first line containing `needle`, or -1. */
function lineOf(script: string, needle: string): number {
	return script.split("\n").findIndex(line => line.includes(needle) && !line.trimStart().startsWith("#"));
}

describe("fork release Mac script (owner, 2026-12-16)", () => {
	it("builds the draft's exact commit in a fresh worktree, with version set and plugins setup before the build", () => {
		const script = readMacScript();
		assert.ok(lineOf(script, "targetCommitish") >= 0, "reads the draft's commit");
		assert.ok(lineOf(script, 'worktree add --quiet --detach "$WT" "$SHA"') >= 0);
		const ci = lineOf(script, "npm ci");
		const plugins = lineOf(script, "npm run plugins:setup");
		const version = lineOf(script, 'npm pkg set version="$VERSION"');
		const build = lineOf(script, "npm run build");
		assert.ok(ci >= 0 && plugins > ci && version > ci);
		assert.ok(plugins < build && version < build);
		const order = ["node scripts/smoke-provider-runtime.mjs", "node scripts/build-server.mjs", "node scripts/smoke-server.mjs --electron", "npx electron-builder"]
			.map(step => lineOf(script, step));
		assert.ok(order.every((index, i) => index > build && (i === 0 || index > order[i - 1]!)), "the same steps, in order, after the build");
	});

	// Owner 2026-12-06: without a signing identity electron-builder left the Mac bundle with only Electron's
	// linker stub signature, so downloads showed "damaged" and the self-updater's codesign check refused them.
	// Fork builds are ad-hoc signed; hardened runtime is off (with it, dyld refuses the ad-hoc Electron framework).
	it("ad-hoc signs the Mac app without hardened runtime and verifies the signature before publishing", () => {
		const script = readMacScript();
		const builder = lineOf(script, "npx electron-builder");
		const builderLine = script.split("\n")[builder]!;
		for (const flag of ["--mac --arm64", "--publish always", "-c.mac.notarize=false", "-c.mac.identity=-", "-c.mac.hardenedRuntime=false"]) {
			assert.ok(builderLine.includes(flag), flag);
		}
		assert.match(script, /CSC_IDENTITY_AUTO_DISCOVERY=false \\\n\s*npx electron-builder/);
		const verify = lineOf(script, "codesign --verify --deep --strict --verbose=2 dist/mac-arm64/LearnHarness.app");
		assert.ok(verify > builder, "the signature check runs after electron-builder");
		assert.ok(verify < lineOf(script, "gh release edit"), "and before publishing");
	});

	// plan 041 part 2 + owner 2026-12-06: publish only with every asset and both feeds, as a full release marked Latest.
	it("publishes a full release marked Latest only after every asset and both feeds are on the draft", () => {
		const script = readMacScript();
		for (const name of ["-arm64.dmg", "-arm64-mac.zip", "-arm64-mac.zip.blockmap", ".AppImage", ".deb", "fork-mac.yml", "fork-linux.yml"]) {
			assert.ok(script.includes(name), name);
		}
		const publish = lineOf(script, "gh release edit");
		assert.ok(script.split("\n")[publish]!.includes("--draft=false --prerelease=false --latest"));
		assert.ok(lineOf(script, "missing_assets)") >= 0 && lineOf(script, "missing_assets)") < publish, "waits for missing assets first");
		assert.ok(lineOf(script, 'IS_DRAFT" != true') >= 0, "refuses an already published release");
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
