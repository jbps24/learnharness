# 028 — The break screen shows whether the lesson is still being prepared

Status: **approved** 2026-11-28.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Every part carries its own texts and rules (the ladder hands each part only its own section); texts marked **confirmed** are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 027; re-locate by symbol name.

## What this fixes

Plan 027 starts the return turn at Take, but it needs the Mac awake. On 2026-11-28 the lid was closed 9 s after Take (`pmset`: Clamshell Sleep 11:55:47), so the turn only finished after the learner was back. The learner cannot see whether the background work is done. From now on the break screen says so in one line: still preparing, ready (the lid can be closed), or the preparation failed.

## Owner decisions (2026-11-28)

1. "Ready" means everything for this chat is done: the return turn, any compaction, and this chat's background jobs (figure, demo, PDF reading), including a teacher turn such a job's result wakes.
2. One status line under the break text (spinner while preparing, check when ready), not one line per step.
3. The server decides the status; the break screen only shows it (approach B: no client-side guessing, so "ready" never flashes in the gap between the turn ending and compaction starting).
4. Texts (**confirmed** 2026-11-28, verbatim), see Part 2.

## Part 1 — The server's break preparation status

Form: full

Rules:
- New pure function in `src/core/breaks.ts`: `breakPrepStatus(messages, toolCallId, facts): "preparing" | "ready" | "failed"`, with `facts = { turnRunning: boolean; compactionRunning: boolean; jobsRunning: boolean; wakePending: boolean }`.
  - `"preparing"` when any fact is true.
  - Otherwise `"ready"` when a teacher reply was written after that break's `break-taken` marker (an assistant message whose `stopReason` is not `"error"` and not `"aborted"`), else `"failed"`.
- The "reply written after `break-taken`" check moves into one exported core helper (e.g. `returnTurnWritten(messages, toolCallId)`); the Continue path of `app/api/chats/[id]/break/route.ts` (today's inline `takenIdx` / `replied`) uses it too, unchanged in behaviour.
- New query in `src/server/jobs.ts`: `wakePending(chatId)`: true when the chat's steer queue holds an entry that is waking, or one not deferred that `automaticFollowUpAllowed(chatId, …)` would deliver now (a wake turn is about to start). An entry held back by an open question (the return turn ended on a question) does not count: it waits for the learner, not for the Mac.
- New server function (e.g. `breakPrep(chatId)` in `src/server`): `undefined` unless the chat's latest break is `taken` (`breakState(...).latest?.outcome === "taken"`); otherwise `breakPrepStatus` with `turnRunning = isTurnRunning(chatId)`, `compactionRunning = compactionInFlight(chatId)`, `jobsRunning = listJobs(chatId).some(j => j.status === "running")`, `wakePending = wakePending(chatId)`.
- `app/api/jobs/route.ts` GET adds `breakPrep` (the value above, omitted when `undefined`) next to `jobs` and `turnInFlight`.
- Ordering that makes this exact (checked, no change needed): the post-turn tail in `src/server/chat-handler.ts` calls `releaseOwnership()` (which emits `turn-settled`) and then `kickCompaction(...)` in the same synchronous block, and `kickCompaction` marks the compaction in flight synchronously, so any request handled after `turn-settled` already sees `compactionInFlight`.

Tests: new `tests/break-prep-status.test.ts` (each fact alone → preparing; none + reply after take → ready; none + no reply → failed; a reply with stopReason error/aborted → failed; a reply before the take does not count), new `tests/break-prep-wake-pending.test.ts` (queued deliverable steer → true; waking → true; deferred → false; held by an open question → false; empty → false), new `tests/break-prep-route.test.ts` (jobs GET carries `breakPrep` during a taken break; omitted with no break, a skipped break, an ended break). Updated (named here): none; the break-route Continue tests keep passing unchanged.

## Part 2 — The status line on the break screen

Form: light

Rules:
- `components/chat.tsx`: the jobs fetch (`fetchJobs`, `/api/jobs?chatId=`) also reads `breakPrep` and keeps it in state; it is refetched (through the existing debounced fetch path) on `turn-started`, `turn-settled`, `compaction-changed`, `jobs-changed` and `record-changed` for this chat while a break is taken. The value is passed to `BreakScreen` as a new prop `prep?: "preparing" | "ready" | "failed"`.
- `components/break-screen.tsx`: below the break text (`BEFORE_ZERO` / `PAST_ZERO`), above **Continue lesson**, one line:
  - `"preparing"`: `BrailleSpinner` + text 1.
  - `"ready"`: a check icon + text 2.
  - `"failed"`: text 3 (no icon).
  - `prep` undefined (status not known yet): no line.
  - Styling as the break text (`text-sm text-muted-foreground`); `data-testid="break-prep"` with `data-state` set to the status.
- Texts (**confirmed** 2026-11-28, verbatim):
  1. `Preparing the next part of the lesson…`
  2. `Ready. You can close the lid.`
  3. `The next part could not be prepared. It starts when you continue.`
- Docs: `docs/architecture.md`, Breaks step 5 (**Screen**): add one sentence on the status line and that the server decides it (`breakPrep` on the jobs GET).

Tests: new `tests/break-screen-prep.test.tsx` (each status renders its text verbatim and `data-state`; undefined renders no line; the line sits between the break text and the button), new `tests/break-prep-client.test.tsx` (the chat view passes `breakPrep` from the jobs response to the break screen and refetches on `turn-settled` and `compaction-changed`).

## Verification

- Gates per part; build + install as `after_plan`.
- Hand check: take a break, keep the lid open: the line shows "Preparing…", then "Ready. You can close the lid." once the return turn (and any compaction or figure) is done. Continue shows the lesson with no wait.

## Status per part

- Part 1: **green** 2026-11-28 (build-review/20261128-123958-028-part-1, full, 5 rounds). wakePending also treats a queue held by a dismissal or question recovery as held (the pump holds its wake there too); a waking entry counts even when an open question holds the rest.
- Part 2: **green** 2026-11-28 (build-review/20261128-135237-028-part-2, light; fix rounds 20261128-132233 stale breakPrep across breaks, 133220 side-chats fake, 134016 MouseEvent in the test). breakPrep is fetched when a break becomes taken and cleared outside a taken break. The spinner's label is "Preparing". One unrelated 120 s timeout in tests/antigravity-resume.test.ts in one verify run (passes alone and in a full run).
- after_plan: build ok 2026-11-28; install not done: LearnHarness was running.
