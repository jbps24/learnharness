# 053 — CI restarts a job that never got a machine

Status: **done** 2026-12-08, green (full, one fix round). On the branch; goes to `main` with the next change, not on its own.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part in the form written under its heading (`execute-plan` skill).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

On 2026-12-07 and 2026-12-08 GitHub had no free Mac machine for `Standalone (mac-arm64)` and dropped the job after 15 minutes (runs 47935300093 and 48019812093). All other jobs passed. No setting for that wait is known; `timeout-minutes` only counts once a job runs.

How such a job looks in the API: conclusion `cancelled`, `runner_id` 0, no steps, and a check annotation `The job was not acquired by Runner of type hosted even after multiple attempts`. The run's conclusion is `failure`.

Owner decision (2026-12-08): restart such jobs automatically.

## Approach

One small workflow on the fork watches **CI** and **Fork release**. Its single job restarts and waits in a loop. It does not rely on being triggered again: GitHub documents that events caused by the built-in token start no new runs (except dispatches), and whether that covers a restarted run's `workflow_run` event is not settled. For the same reason it starts the fork release itself when a restarted `main` CI turns green and no release run appears.

Not chosen: a personal access token (a secret the owner would have to create and renew).

## Part 1 — Restart workflow
Form: full

**Goal.** When a CI or Fork release run on the fork fails only because a job never got a machine, its failed jobs are restarted, up to 6 times. A real failure is never restarted.

**New `.github/workflows/retry-missing-runner.yml`**, name `Retry missing runner`
- `on: workflow_run`, `workflows: [CI, Fork release]`, `types: [completed]`.
- One job on `ubuntu-24.04`, `timeout-minutes: 350`, only if the repository is `jbps24/learnharness`, the run's conclusion is `failure`, and its `triggering_actor.login` is not `github-actions[bot]` (the loop's own restarts).
- `permissions`: `actions: write`, `checks: read`, `contents: read`. Concurrency group per run id, nothing cancelled.
- Checks out the default branch only, never the code of the failed run, and runs `node scripts/retry-missing-runner.mjs <run id>`. No `npm ci`.

**New `scripts/retry-missing-runner.mjs`**, Node built-ins and the `gh` CLI only; the decisions are exported pure functions.
- A job **never got a machine** when its conclusion is `cancelled` or `failure`, it has no runner and no steps, and an annotation contains `was not acquired by Runner`.
- **Restart** (`POST …/actions/runs/<id>/rerun-failed-jobs`) only when all of these hold; otherwise log the reason and end with exit code 0:
  - at least one job never got a machine, and every other job ended `success` or `skipped`;
  - the run is still at the attempt that was looked at;
  - for CI, there is no newer CI run on the same branch (restarting the old one would cancel it);
  - fewer than 6 restarts so far.
- After a restart, wait until that attempt completes (ask every 60 s), then decide again. A failed API call is repeated up to 5 times, 60 s apart, except the restart call itself: before repeating that one, read the run's attempt, and don't repeat it if the attempt has moved on.
- **Release hand-over:** when a restarted CI run with event `push` on `main` ends in `success`, wait 3 minutes. If no Fork release run (event `workflow_run` or `workflow_dispatch`) was created since that success, start one by dispatch with the CI run's id.

**`.github/workflows/fork-release.yml`**
- Also `workflow_dispatch` with a required input `ci_run_id`.
- A first step of `draft` finds the commit: from `github.event.workflow_run.head_sha`, or for a dispatch from that CI run, which must be a successful `push` run of `ci.yml` on `main`, else the job fails. `draft` gives it out as `head_sha`, and every checkout and the release target use it. The input is passed through `env`, never inserted into a shell line, and must be digits only.
- The job condition allows `workflow_dispatch` on the fork and keeps the `workflow_run` rule as it is. `draft` gets `actions: read`.

**Docs.** `docs/architecture.md`, where the fork release is described: two sentences on the restart workflow.

**Tests**
- New `tests/retry-missing-runner.test.ts`, with a fake API and a fake clock: the recorded job shape is restarted; a real failure beside it is not; a run cancelled by hand is not; a missing annotation is not; a newer attempt or newer CI run ends the loop; the 6th restart is the last; success after a restart ends it; repeated API errors; a restart call that failed but took effect is not repeated; hand-over only for `main` pushes without a release run.
- New `tests/retry-missing-runner-workflow.test.ts`: triggers, repository and actor conditions, exact permissions, checkout without a foreign ref.
- `tests/fork-release-workflow.test.ts` changes only where it pins the trigger, the condition, the permissions or the commit expression; new cases for the dispatch path.

## Last stage

The app does not change. The ladder's `after_plan` still builds and installs it; LearnHarness Local must be closed.

The workflow is active only once it is on the fork's `main`. Merging it publishes a fork release, like every merge.

## Verification

After the merge, the next failed run on the fork shows a `Retry missing runner` run. For a missing Mac machine it restarts the job; for a real failure its log says why it did not.

## Status per part

| Part | Status |
|---|---|
| 1 Restart workflow | green 2026-12-08 |
| Build and install | not needed, the app did not change |
