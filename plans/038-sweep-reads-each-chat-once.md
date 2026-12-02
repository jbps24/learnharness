# 038 — The stale-job sweep reads each chat once

Status: **done** 2026-12-01. Part 1 inline (TDD: new test red, "the sweep read the chat 20 times", then green); typecheck, lint (1 pre-existing warning) and the full suite (7,346 pass, 0 fail) green. Installed 2026-12-01 11:12; server CPU per answer 12.5 → 6.4 s, getChat 6.8 → 1.3 s.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## What this fixes

After plan 037 the renderer is cool, but the server still burns CPU while an answer streams. Profiled 2026-12-01 on the installed build (owner's SpeechSignalProcessing chat: 7 MB, 1,919 messages; 180 job records, 150 of them for that chat), one streamed answer costs 12.5 s of server CPU. `chatStore.getChat` (read plus `JSON.parse` of the whole record) takes 6.8 s of that, and **5.1 s comes from one loop**:

- `recoverStaleJobs` (`src/server/jobs.ts`) runs on every `/api/jobs` fetch (throttled to once per 30 s; the client refetches on `turn-started` / `turn-settled`, and the active-jobs aggregate also goes through `listJobs`).
- It iterates `stores.chatStore.listChats()`, then every job of each chat, and for each non-course job calls `if (!stores.chatStore.getChat(job.chatId)) continue;`. That parses the 7 MB record **once per job**: about 150 parses, ~2.5 s with the server's event loop blocked, which also stalls the streamed answer.

The check is redundant. `jobStore.listJobs(chat.id)` returns only jobs with `job.chatId === chat.id`, and `chat` comes from `listChats()`, which lists only records `getChat` reads as non-null. Nothing inside the synchronous loop deletes a chat, so the chat still exists when its jobs are visited.

Out of scope (owner decision 2026-12-01): a server-side record cache (the other `getChat` calls cost ~0.7 s per answer; a shared cached record would need freezing, a `globalThis` home and stat checks), and `jobStore.listJobs` reading every job file once per chat.

## Part 1 — Check each chat once in the sweep
Form: inline

**Goal.** `recoverStaleJobs` no longer calls `stores.chatStore.getChat` once per job just to test that the job's chat exists. Its decisions (which jobs it restores, re-runs, marks failed or skips) do not change.

**Rules.** Tests first. New test file only. Existing tests keep passing unchanged (`tests/jobs.test.ts` "stale-job recovery sweep (liveness-gated)", `tests/course-assign-jobs.test.ts`).

**Changes**
- `src/server/jobs.ts` `recoverStaleJobs`: delete the line `if (!stores.chatStore.getChat(job.chatId)) continue;`, and add a one-line comment where it was: the chat comes from `listChats()` and `listJobs(chat.id)` returns only its jobs, so it exists. Nothing else changes. The course-assign branch's `getChat(job.chatId)?.courseMaterial` read stays (it needs the record's content, and it runs only for an interrupted running assignment).

**Tests** (new `tests/sweep-chat-reads.test.ts`)
- Reads: create one chat with a user message and 20 finished jobs (`status: "done"`, no pending delivery) for it. Wrap `stores.chatStore.getChat` to record the ids it is called with, reset the sweep throttle (`globalThis.__lhWakePipeline.lastSweepAt = 0`, as `tests/jobs.test.ts` does), run `recoverStaleJobs()`, restore the wrapper. Assert the sweep made **zero** direct `getChat` calls for this chat's id (count only this id: the jobs dir is shared with other test files).
- Recovery unchanged: an orphan running job (no loop registration, no result) for a chat that exists is still re-spawned once (`setJobRespawn` collects ids; assert this test's job id is in it). Filter by this test's ids only. Re-delivery of a stored result through the sweep stays covered by the existing `tests/jobs.test.ts` case "an orphan WITH a stored result is re-delivered".
- Deleted chat: a job whose chat record file was deleted (`chatStore.deleteChat`) is not visited (no respawn of its id), as today.

**Measurement (after install, by Claude; not a gate).** Re-run the 2026-12-01 loop with the server under `node --cpu-prof` (scratchpad `drive2.mjs`, which sends through the composer). Report server CPU per answer against 12.5 s, and `getChat`'s inclusive time against 6.8 s.

**Hand check (installed app).** Open the SpeechSignalProcessing lesson and send something; the answer streams without the brief freezes, and background jobs (the activity list) still show and finish as before.
