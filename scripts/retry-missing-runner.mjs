#!/usr/bin/env node
/**
 * Restarts the failed jobs of a CI or Fork release run when they failed only because a job
 * never got a machine. Node built-ins and the gh CLI only (plan 053).
 */
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MAX_RESTARTS = 6;
const POLL_MS = 60_000;
const API_RETRIES = 5;
const HANDOVER_WAIT_MS = 180_000;
const HANDOVER_WINDOW_MS = 60_000;

/** A job never got a machine: cancelled/failed, no runner, no steps, and the runner annotation. */
export function jobNeverGotMachine(job, annotations) {
	if (job.conclusion !== "cancelled" && job.conclusion !== "failure") return false;
	if (job.runner_id || job.runner_name) return false;
	if (job.steps && job.steps.length > 0) return false;
	return annotations.some(a => typeof a.message === "string" && a.message.includes("was not acquired by Runner"));
}

/** Runs the decision loop for one run id. Throws when an API call keeps failing. */
export async function retryMissingRunner(runId, { api, sleep, log }) {
	const withRetry = async call => {
		for (let i = 0; ; i += 1) {
			try {
				return await call();
			} catch (error) {
				if (i >= API_RETRIES) throw error;
				log(`API call failed (${error instanceof Error ? error.message : error}); repeating in 60 s`);
				await sleep(POLL_MS);
			}
		}
	};

	let restarts = 0;
	for (;;) {
		let run = await withRetry(() => api.getRun(runId));
		while (run.status !== "completed") {
			await sleep(POLL_MS);
			run = await withRetry(() => api.getRun(runId));
		}
		if (run.conclusion !== "failure") {
			log(`Run ${runId} ended ${run.conclusion}; nothing to restart.`);
			return;
		}
		if (restarts >= MAX_RESTARTS) {
			log(`Run ${runId} already restarted ${restarts} times; giving up.`);
			return;
		}
		const attempt = run.run_attempt;
		const jobs = await withRetry(() => api.listJobs(runId, attempt));
		let missing = 0;
		let real = 0;
		for (const job of jobs) {
			if (job.conclusion === "success" || job.conclusion === "skipped") continue;
			const annotations =
				job.conclusion === "cancelled" || job.conclusion === "failure"
					? await withRetry(() => api.listAnnotations(job.id))
					: [];
			if (jobNeverGotMachine(job, annotations)) missing += 1;
			else real += 1;
		}
		if (missing === 0) {
			log(`Run ${runId}: no job without a machine; not restarting.`);
			return;
		}
		if (real > 0) {
			log(`Run ${runId}: a job failed for another reason; not restarting.`);
			return;
		}
		const current = await withRetry(() => api.getRun(runId));
		if (current.run_attempt !== attempt) {
			log(`Run ${runId} moved on to attempt ${current.run_attempt}; not restarting attempt ${attempt}.`);
			return;
		}
		if (run.name === "CI") {
			const runs = await withRetry(() => api.listCiRuns(run.head_branch));
			const newer = runs.some(other => other.id !== runId && Date.parse(other.created_at) > Date.parse(run.created_at));
			if (newer) {
				log(`A newer CI run exists on ${run.head_branch}; not restarting ${runId}.`);
				return;
			}
		}

		log(`Restarting failed jobs of run ${runId} (restart ${restarts + 1} of ${MAX_RESTARTS}).`);
		restarts += 1;
		let moved = false;
		for (let i = 0; ; i += 1) {
			try {
				await api.rerunFailedJobs(runId);
				break;
			} catch (error) {
				// The call may have taken effect: repeat only while the attempt has not moved on.
				const after = await withRetry(() => api.getRun(runId));
				if (after.run_attempt !== attempt) {
					moved = true;
					break;
				}
				if (i >= API_RETRIES) throw error;
				log(`Restart call failed (${error instanceof Error ? error.message : error}); repeating in 60 s`);
				await sleep(POLL_MS);
			}
		}
		if (moved) log(`Restart of run ${runId} took effect despite the error.`);

		let next;
		for (;;) {
			await sleep(POLL_MS);
			next = await withRetry(() => api.getRun(runId));
			if (next.run_attempt > attempt && next.status === "completed") break;
		}
		if (next.conclusion === "success") {
			if (next.name === "CI" && next.event === "push" && next.head_branch === "main") {
				const successAt = next.updated_at ? Date.parse(next.updated_at) : Date.now();
				await sleep(HANDOVER_WAIT_MS);
				const releases = await withRetry(() => api.listForkReleaseRuns());
				const started = releases.some(
					r =>
						(r.event === "workflow_run" || r.event === "workflow_dispatch") &&
						r.conclusion !== "skipped" &&
						Date.parse(r.created_at) >= successAt - HANDOVER_WINDOW_MS,
				);
				if (started) {
					log("A Fork release run already exists; no hand-over.");
				} else {
					log(`Starting Fork release for CI run ${runId}.`);
					await withRetry(() => api.dispatchForkRelease(runId));
				}
			}
			log(`Run ${runId} succeeded after ${restarts} restart(s).`);
			return;
		}
		if (next.conclusion !== "failure") {
			log(`Run ${runId} ended ${next.conclusion} after a restart; stopping.`);
			return;
		}
	}
}

function gh(args) {
	return execFileAsync("gh", args, { maxBuffer: 64 * 1024 * 1024 }).then(result => result.stdout);
}

function parseLines(text) {
	return text
		.split("\n")
		.filter(line => line.trim())
		.map(line => JSON.parse(line));
}

function ghApi(repo) {
	return {
		async getRun(runId) {
			return JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${runId}`]));
		},
		async listJobs(runId, attempt) {
			return parseLines(
				await gh(["api", "--paginate", `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`, "--jq", ".jobs[]"]),
			);
		},
		async listAnnotations(jobId) {
			return JSON.parse(await gh(["api", `repos/${repo}/check-runs/${jobId}/annotations`]));
		},
		async listCiRuns(branch) {
			const text = await gh([
				"api",
				`repos/${repo}/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(branch)}&per_page=30`,
				"--jq",
				".workflow_runs[]",
			]);
			return parseLines(text);
		},
		async rerunFailedJobs(runId) {
			await gh(["api", "-X", "POST", `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`]);
		},
		async listForkReleaseRuns() {
			return parseLines(await gh(["api", `repos/${repo}/actions/workflows/fork-release.yml/runs?per_page=30`, "--jq", ".workflow_runs[]"]));
		},
		async dispatchForkRelease(ciRunId) {
			await gh(["workflow", "run", "fork-release.yml", "--repo", repo, "--ref", "main", "-f", `ci_run_id=${ciRunId}`]);
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const runId = process.argv[2];
	const repo = process.env.GITHUB_REPOSITORY;
	if (!runId || !/^[0-9]+$/.test(runId) || !repo) {
		console.error("usage: GITHUB_REPOSITORY=owner/repo node scripts/retry-missing-runner.mjs <run id>");
		process.exit(2);
	}
	await retryMissingRunner(Number(runId), {
		api: ghApi(repo),
		sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
		log: message => console.log(message),
	});
}
