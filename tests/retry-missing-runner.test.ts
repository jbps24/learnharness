/** Tests for retrying CI/release jobs that never got a runner. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobNeverGotMachine, retryMissingRunner } from "../scripts/retry-missing-runner.mjs";

type FakeRun = {
	id: number;
	name: string;
	event: string;
	head_branch: string;
	status: string;
	conclusion: string | null;
	run_attempt: number;
	created_at: string;
	updated_at?: string;
};

type FakeJob = {
	id: number;
	conclusion: string;
	runner_id: number | null;
	runner_name: string | null;
	steps: unknown[];
};

function makeHarness(handlers: {
	getRun: (runId: number, callIndex: number) => FakeRun | Promise<FakeRun>;
	listJobs?: (runId: number, attempt: number, callIndex: number) => FakeJob[] | Promise<FakeJob[]>;
	listAnnotations?: (jobId: number, callIndex: number) => { message: string }[] | Promise<{ message: string }[]>;
	listCiRuns?: (branch: string, callIndex: number) => FakeRun[] | Promise<FakeRun[]>;
	rerunFailedJobs?: (runId: number, callIndex: number) => void | Promise<void>;
	listForkReleaseRuns?: (callIndex: number) => FakeRun[] | Promise<FakeRun[]>;
	dispatchForkRelease?: (ciRunId: number, callIndex: number) => void | Promise<void>;
}) {
	const counts = {
		getRun: 0,
		listJobs: 0,
		listAnnotations: 0,
		listCiRuns: 0,
		rerunFailedJobs: 0,
		listForkReleaseRuns: 0,
		dispatchForkRelease: 0,
	};
	const rerunCalls: number[] = [];
	const dispatchCalls: number[] = [];
	const sleeps: number[] = [];
	const logs: string[] = [];

	const api = {
		async getRun(runId: number) {
			counts.getRun += 1;
			return handlers.getRun(runId, counts.getRun);
		},
		async listJobs(runId: number, attempt: number) {
			counts.listJobs += 1;
			return handlers.listJobs ? handlers.listJobs(runId, attempt, counts.listJobs) : [];
		},
		async listAnnotations(jobId: number) {
			counts.listAnnotations += 1;
			return handlers.listAnnotations ? handlers.listAnnotations(jobId, counts.listAnnotations) : [];
		},
		async listCiRuns(branch: string) {
			counts.listCiRuns += 1;
			return handlers.listCiRuns ? handlers.listCiRuns(branch, counts.listCiRuns) : [];
		},
		async rerunFailedJobs(runId: number) {
			counts.rerunFailedJobs += 1;
			rerunCalls.push(runId);
			if (handlers.rerunFailedJobs) {
				return handlers.rerunFailedJobs(runId, counts.rerunFailedJobs);
			}
		},
		async listForkReleaseRuns() {
			counts.listForkReleaseRuns += 1;
			return handlers.listForkReleaseRuns ? handlers.listForkReleaseRuns(counts.listForkReleaseRuns) : [];
		},
		async dispatchForkRelease(ciRunId: number) {
			counts.dispatchForkRelease += 1;
			dispatchCalls.push(ciRunId);
			if (handlers.dispatchForkRelease) {
				return handlers.dispatchForkRelease(ciRunId, counts.dispatchForkRelease);
			}
		},
	};

	const sleep = async (ms: number) => {
		sleeps.push(ms);
	};
	const log = (message: string) => {
		logs.push(message);
	};

	return { api, sleep, log, rerunCalls, dispatchCalls, sleeps, logs, counts };
}

describe("jobNeverGotMachine", () => {
	// plan 053 part 1: conclusion cancelled or failure, no runner, no steps, annotation contains 'was not acquired by Runner'
	it("returns true for the recorded missing-runner job shape on cancelled or failure", () => {
		const cancelledJob: FakeJob = {
			id: 1,
			conclusion: "cancelled",
			runner_id: null,
			runner_name: null,
			steps: [],
		};
		const failedJob: FakeJob = {
			id: 2,
			conclusion: "failure",
			runner_id: null,
			runner_name: null,
			steps: [],
		};
		const annotations = [{ message: "The job was not acquired by Runner within the allotted time." }];
		assert.equal(jobNeverGotMachine(cancelledJob, annotations), true);
		assert.equal(jobNeverGotMachine(failedJob, annotations), true);
	});

	// plan 053 part 1: missing annotation, runner present, steps present, or non-failure conclusion returns false
	it("returns false when annotation is missing, runner or steps exist, or conclusion is success/skipped", () => {
		const base: FakeJob = {
			id: 1,
			conclusion: "cancelled",
			runner_id: null,
			runner_name: null,
			steps: [],
		};
		const goodNote = [{ message: "was not acquired by Runner" }];
		assert.equal(jobNeverGotMachine(base, []), false);
		assert.equal(jobNeverGotMachine(base, [{ message: "The operation was canceled." }]), false);
		assert.equal(jobNeverGotMachine({ ...base, runner_id: 99, runner_name: "GitHub Actions 1" }, goodNote), false);
		assert.equal(jobNeverGotMachine({ ...base, steps: [{ name: "Checkout" }] }, goodNote), false);
		assert.equal(jobNeverGotMachine({ ...base, conclusion: "success" }, goodNote), false);
		assert.equal(jobNeverGotMachine({ ...base, conclusion: "skipped" }, goodNote), false);
	});

	it("treats runner_id 0, null, and undefined with empty runner_name as no runner", () => {
		const note = [{ message: "The job was not acquired by Runner within the allotted time." }];
		assert.equal(jobNeverGotMachine({ conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [] }, note), true);
		assert.equal(jobNeverGotMachine({ conclusion: "cancelled", runner_id: undefined, runner_name: "", steps: [] }, note), true);
		assert.equal(jobNeverGotMachine({ conclusion: "cancelled", runner_id: 99, runner_name: "", steps: [] }, note), false);
		assert.equal(jobNeverGotMachine({ conclusion: "cancelled", runner_id: 0, runner_name: "GitHub Actions 1", steps: [] }, note), false);
	});
});

describe("retryMissingRunner", () => {
	// plan 053 part 1: recorded job shape alongside success/skipped jobs is restarted; success after restart ends loop
	it("restarts the recorded missing-runner shape and stops when the restarted attempt succeeds", async () => {
		let restarted = false;
		let polls = 0;
		const h = makeHarness({
			rerunFailedJobs() {
				restarted = true;
			},
			getRun() {
				if (!restarted) {
					return {
						id: 100,
						name: "Fork release",
						event: "workflow_run",
						head_branch: "main",
						status: "completed",
						conclusion: "failure",
						run_attempt: 1,
						created_at: "2026-12-08T10:00:00Z",
					};
				}
				polls += 1;
				if (polls === 1) {
					return {
						id: 100,
						name: "Fork release",
						event: "workflow_run",
						head_branch: "main",
						status: "in_progress",
						conclusion: null,
						run_attempt: 2,
						created_at: "2026-12-08T10:00:00Z",
					};
				}
				return {
					id: 100,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: "success",
					run_attempt: 2,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [
					{ id: 10, conclusion: "success", runner_id: 1, runner_name: "ubuntu", steps: [{ name: "build" }] },
					{ id: 11, conclusion: "skipped", runner_id: null, runner_name: null, steps: [] },
					{ id: 12, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] },
				];
			},
			listAnnotations(jobId) {
				return jobId === 12 ? [{ message: "Job was not acquired by Runner" }] : [];
			},
		});

		await retryMissingRunner(100, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, [100]);
		assert.ok(h.sleeps.length >= 1);
		assert.ok(h.sleeps.every(ms => ms === 60_000));
	});

	// plan 053 part 1: a real failure beside a missing-runner job is never restarted
	it("does not restart when another job has a real failure", async () => {
		const h = makeHarness({
			getRun() {
				return {
					id: 101,
					name: "CI",
					event: "pull_request",
					head_branch: "feat",
					status: "completed",
					conclusion: "failure",
					run_attempt: 1,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [
					{ id: 21, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] },
					{ id: 22, conclusion: "failure", runner_id: 5, runner_name: "ubuntu", steps: [{ name: "test" }] },
				];
			},
			listAnnotations(jobId) {
				return jobId === 21 ? [{ message: "was not acquired by Runner" }] : [];
			},
		});

		await retryMissingRunner(101, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, []);
		assert.ok(h.logs.length > 0);
	});

	// plan 053 part 1: a run cancelled by hand (missing annotation) is not restarted
	it("does not restart a run cancelled by hand without the missing-runner annotation", async () => {
		const h = makeHarness({
			getRun() {
				return {
					id: 102,
					name: "CI",
					event: "pull_request",
					head_branch: "feat",
					status: "completed",
					conclusion: "failure",
					run_attempt: 1,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [{ id: 31, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "The operation was canceled." }];
			},
		});

		await retryMissingRunner(102, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, []);
		assert.ok(h.logs.length > 0);
	});

	// plan 053 part 1: a newer attempt ends the loop without restarting
	it("ends the loop without restarting if the run attempt has already moved on", async () => {
		let attempt = 1;
		const h = makeHarness({
			getRun() {
				return {
					id: 103,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: "failure",
					run_attempt: attempt,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				attempt = 2;
				return [{ id: 41, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
		});

		await retryMissingRunner(103, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, []);
		assert.ok(h.logs.length > 0);
	});

	// plan 053 part 1: for CI, a newer CI run on the same branch ends the loop
	it("ends the loop without restarting CI when a newer CI run exists on the same branch", async () => {
		const h = makeHarness({
			getRun() {
				return {
					id: 104,
					name: "CI",
					event: "push",
					head_branch: "main",
					status: "completed",
					conclusion: "failure",
					run_attempt: 1,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [{ id: 51, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
			listCiRuns() {
				return [
					{
						id: 104,
						name: "CI",
						event: "push",
						head_branch: "main",
						status: "completed",
						conclusion: "failure",
						run_attempt: 1,
						created_at: "2026-12-08T10:00:00Z",
					},
					{
						id: 105,
						name: "CI",
						event: "push",
						head_branch: "main",
						status: "in_progress",
						conclusion: null,
						run_attempt: 1,
						created_at: "2026-12-08T10:05:00Z",
					},
				];
			},
		});

		await retryMissingRunner(104, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, []);
		assert.ok(h.logs.length > 0);
	});

	// plan 053 part 1: fewer than 6 restarts so far; the 6th restart is the last
	it("stops after the 6th restart and never performs a 7th", async () => {
		let attempt = 1;
		const h = makeHarness({
			getRun() {
				return {
					id: 106,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: "failure",
					run_attempt: attempt,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [{ id: 61, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
			rerunFailedJobs() {
				attempt += 1;
			},
		});

		await retryMissingRunner(106, { api: h.api, sleep: h.sleep, log: h.log });
		assert.equal(h.rerunCalls.length, 6);
		assert.ok(h.logs.length > 0);
	});

	// plan 053 part 1: a failed API call is repeated up to 5 times, 60 s apart
	it("retries transient API errors 60 s apart and fails after 5 failed retries", async () => {
		let restarted107 = false;
		const transient = makeHarness({
			rerunFailedJobs() {
				restarted107 = true;
			},
			getRun() {
				return {
					id: 107,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: restarted107 ? "success" : "failure",
					run_attempt: restarted107 ? 2 : 1,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs(_runId, _attempt, n) {
				if (n <= 2) throw new Error("502 Bad Gateway");
				return [{ id: 71, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
		});

		await retryMissingRunner(107, { api: transient.api, sleep: transient.sleep, log: transient.log });
		assert.deepEqual(transient.rerunCalls, [107]);
		assert.deepEqual(transient.sleeps.slice(0, 2), [60_000, 60_000]);
		assert.ok(transient.sleeps.every(ms => ms === 60_000));

		const persistent = makeHarness({
			getRun() {
				throw new Error("503 Service Unavailable");
			},
		});

		await assert.rejects(() => retryMissingRunner(108, { api: persistent.api, sleep: persistent.sleep, log: persistent.log }));
		assert.equal(persistent.counts.getRun, 6);
		assert.deepEqual(persistent.sleeps, [60_000, 60_000, 60_000, 60_000, 60_000]);
	});

	// plan 053 part 1: before repeating restart call, read run attempt and do not repeat if attempt moved on
	it("does not repeat a failed restart call when the run attempt has already moved on", async () => {
		let attempt = 1;
		const h = makeHarness({
			getRun() {
				return {
					id: 109,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: attempt === 1 ? "failure" : "success",
					run_attempt: attempt,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [{ id: 81, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
			rerunFailedJobs() {
				attempt = 2;
				throw new Error("timeout after server accepted rerun");
			},
		});

		await retryMissingRunner(109, { api: h.api, sleep: h.sleep, log: h.log });
		assert.equal(h.rerunCalls.length, 1);
	});

	// plan 053 part 1: restarted main push CI ending in success waits 3 minutes and dispatches Fork release if none exists
	it("hands over to Fork release after 3 minutes for a restarted main push CI run without a release run", async () => {
		let restarted = false;
		const h = makeHarness({
			rerunFailedJobs() {
				restarted = true;
			},
			getRun() {
				return {
					id: 110,
					name: "CI",
					event: "push",
					head_branch: "main",
					status: "completed",
					conclusion: restarted ? "success" : "failure",
					run_attempt: restarted ? 2 : 1,
					created_at: "2026-12-08T10:00:00Z",
					updated_at: "2026-12-08T10:10:00Z",
				};
			},
			listJobs() {
				return [{ id: 91, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
			},
			listAnnotations() {
				return [{ message: "was not acquired by Runner" }];
			},
			listCiRuns() {
				// the current run itself and an older run on the same branch do not block the restart
				return [
					{
						id: 110,
						name: "CI",
						event: "push",
						head_branch: "main",
						status: "completed",
						conclusion: "failure",
						run_attempt: 1,
						created_at: "2026-12-08T10:00:00Z",
					},
					{
						id: 90,
						name: "CI",
						event: "push",
						head_branch: "main",
						status: "completed",
						conclusion: "success",
						run_attempt: 1,
						created_at: "2026-12-08T08:00:00Z",
					},
				];
			},
			listForkReleaseRuns() {
				return [
					{
						id: 200,
						name: "Fork release",
						event: "workflow_run",
						head_branch: "main",
						status: "completed",
						conclusion: "success",
						run_attempt: 1,
						created_at: "2026-12-08T09:00:00Z",
					},
				];
			},
		});

		await retryMissingRunner(110, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, [110]);
		assert.ok(h.sleeps.includes(180_000));
		assert.deepEqual(h.dispatchCalls, [110]);
	});

	// plan 053 part 1: no hand-over when a Fork release run exists since success or when CI event/branch is not main push
	it("skips hand-over when a Fork release run was already created or CI was not a main push", async () => {
		const scenario = (id: number, event: string, branch: string, releaseEvent?: string) => {
			let restarted = false;
			return makeHarness({
				rerunFailedJobs() {
					restarted = true;
				},
				getRun() {
					return {
						id,
						name: "CI",
						event,
						head_branch: branch,
						status: "completed",
						conclusion: restarted ? "success" : "failure",
						run_attempt: restarted ? 2 : 1,
						created_at: "2026-12-08T10:00:00Z",
						updated_at: "2026-12-08T10:10:00Z",
					};
				},
				listJobs() {
					return [{ id: id * 10, conclusion: "cancelled", runner_id: null, runner_name: null, steps: [] }];
				},
				listAnnotations() {
					return [{ message: "was not acquired by Runner" }];
				},
				listForkReleaseRuns() {
					return releaseEvent
						? [
								{
									id: id + 1000,
									name: "Fork release",
									event: releaseEvent,
									head_branch: "main",
									status: "queued",
									conclusion: null,
									run_attempt: 1,
									created_at: "2026-12-08T10:11:00Z",
								},
							]
						: [];
				},
			});
		};

		for (const [id, event, branch, releaseEvent] of [
			[111, "push", "main", "workflow_dispatch"],
			[113, "push", "main", "workflow_run"],
			[112, "push", "feature", undefined],
			[114, "pull_request", "main", undefined],
		] as const) {
			const h = scenario(id, event, branch, releaseEvent);
			await retryMissingRunner(id, { api: h.api, sleep: h.sleep, log: h.log });
			assert.deepEqual(h.rerunCalls, [id]);
			assert.deepEqual(h.dispatchCalls, [], `${event} on ${branch} with release ${releaseEvent}`);
		}
	});

	it("restarts the recorded missing-runner shape with runner_id 0 and empty runner_name", async () => {
		let restarted = false;
		const h = makeHarness({
			rerunFailedJobs() {
				restarted = true;
			},
			getRun() {
				return {
					id: 115,
					name: "Fork release",
					event: "workflow_run",
					head_branch: "main",
					status: "completed",
					conclusion: restarted ? "success" : "failure",
					run_attempt: restarted ? 2 : 1,
					created_at: "2026-12-08T10:00:00Z",
				};
			},
			listJobs() {
				return [{ id: 1150, conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [] }];
			},
			listAnnotations() {
				return [{ message: "The job was not acquired by Runner within the allotted time." }];
			},
		});

		await retryMissingRunner(115, { api: h.api, sleep: h.sleep, log: h.log });
		assert.deepEqual(h.rerunCalls, [115]);
	});

	it("treats a non-skipped Fork release run created up to 60 s before updated_at as started, and ignores skipped runs", async () => {
		const runScenario = async (id: number, releases: FakeRun[]) => {
			let restarted = false;
			const h = makeHarness({
				rerunFailedJobs() {
					restarted = true;
				},
				getRun() {
					return {
						id,
						name: "CI",
						event: "push",
						head_branch: "main",
						status: "completed",
						conclusion: restarted ? "success" : "failure",
						run_attempt: restarted ? 2 : 1,
						created_at: "2026-12-08T10:00:00Z",
						updated_at: "2026-12-08T10:10:00Z",
					};
				},
				listJobs() {
					return [{ id: id * 10, conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [] }];
				},
				listAnnotations() {
					return [{ message: "was not acquired by Runner" }];
				},
				listForkReleaseRuns() {
					return releases;
				},
			});
			await retryMissingRunner(id, { api: h.api, sleep: h.sleep, log: h.log });
			return h;
		};

		const before5s = await runScenario(116, [
			{
				id: 2116,
				name: "Fork release",
				event: "workflow_run",
				head_branch: "main",
				status: "queued",
				conclusion: null,
				run_attempt: 1,
				created_at: "2026-12-08T10:09:55Z",
			},
		]);
		assert.deepEqual(before5s.dispatchCalls, []);

		const at60s = await runScenario(117, [
			{
				id: 2117,
				name: "Fork release",
				event: "workflow_run",
				head_branch: "main",
				status: "completed",
				conclusion: "success",
				run_attempt: 1,
				created_at: "2026-12-08T10:09:00Z",
			},
		]);
		assert.deepEqual(at60s.dispatchCalls, []);

		const skippedInWindow = await runScenario(118, [
			{
				id: 2118,
				name: "Fork release",
				event: "workflow_run",
				head_branch: "main",
				status: "completed",
				conclusion: "skipped",
				run_attempt: 1,
				created_at: "2026-12-08T10:09:55Z",
			},
			{
				id: 2119,
				name: "Fork release",
				event: "workflow_run",
				head_branch: "main",
				status: "completed",
				conclusion: "skipped",
				run_attempt: 1,
				created_at: "2026-12-08T10:10:05Z",
			},
		]);
		assert.deepEqual(skippedInWindow.dispatchCalls, [118]);

		const before61s = await runScenario(119, [
			{
				id: 2120,
				name: "Fork release",
				event: "workflow_run",
				head_branch: "main",
				status: "completed",
				conclusion: "success",
				run_attempt: 1,
				created_at: "2026-12-08T10:08:59Z",
			},
		]);
		assert.deepEqual(before61s.dispatchCalls, [119]);
	});
});
