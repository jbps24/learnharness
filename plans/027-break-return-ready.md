# 027 — The return turn is ready when the break ends; quitting ends a break

Status: **approved** 2026-11-27.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Every part carries its own texts and rules (the ladder hands each part only its own section); texts marked **confirmed** are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 026; re-locate by symbol name.

## What this fixes

1. After **Continue lesson** the teacher only then starts writing, so the learner waits right after the break. From now on the return turn is written while the break runs and is there at once.
2. Quitting the app during a break leaves the break running: reopening shows the full-screen break in overtime. From now on quitting ends it.

## Owner decisions (2026-11-27)

1. Pressing **Take** starts the teacher's return turn in the background right away (re-orient in one line, then continue teaching). It lands behind the full-screen break; **Continue lesson** just closes the break. The return note does not say how long the break was.
2. Quitting the app during a break ends the break; reopening shows the lesson, not the break screen. (Closing only the window on macOS keeps the app running and the break with it.)
3. During a taken break, compaction that would be due soon runs while the learner is away: above 70 % of the compaction threshold instead of 100 %.

## Part 1 — The return turn at Take

Form: full

Rules (owner decision 1):
- Take on an open break offer (`app/api/chats/[id]/break/route.ts`, `type: "take"`) no longer only appends `break-taken`: it runs a new chat input `{ type: "break-take"; toolCallId }` through `handleChatInput` (draining the stream, like the one-more-question skip does). `inputAppends` for `break-take` (`src/core/input-events.ts`): the same guards as today's take (pending offer with that id), then the `break-taken` marker (`newBreakTakenMessage`, length from settings) and a `break-note` (`newBreakNoteMessage`, kind `"return"`) carrying the return note below. The turn then runs as any teacher turn (its pre-turn gate also does a due unit cut, so the Take path no longer calls `prepareUnitCutDuringBreak`).
- The return turn does not count as learner activity and does not end the break: `breakState` / `learningClock` (`src/core/breaks.ts`) keep the break `taken` and the learner away while it runs and after it.
- Continue: the break route gets `type: "continue"` (`{ toolCallId }` of the taken break). When a teacher reply was written after that break's `break-taken` marker, or a turn is running, it appends a `break-ended` marker (`newBreakEndedMessage`, real `breakMs`) whose content is `""` and starts no turn; this path is allowed while the return turn runs (no 409). Otherwise (the return turn failed or was aborted before writing) it runs today's `break-continue` input unchanged.
- `components/chat.tsx`: `BreakScreen`'s `onContinue` posts `{ type: "continue", toolCallId }` to the break route instead of sending `break-continue`; errors show as the break error does today.
- Text (**confirmed** 2026-11-27, verbatim), the return note: `[Session note] The learner has just started a break. Write what they will read when they come back: re-orient them in one line (where we are, what's next), then continue teaching. Don't mention the break or its length.`
- `src/agent/prompts/teacher/45-breaks.md` unchanged.

Tests: new `tests/break-return-turn.test.ts` (take appends marker + return note and composes a turn; refused without a pending offer; the break stays taken and the learner away during and after the turn), new `tests/break-continue-ready.test.ts` (reply after take → silent `break-ended` with empty content and no turn; running turn → same, no 409; no reply → `break-continue` path with today's note), new `tests/break-screen-continue.test.tsx` (onContinue posts `continue` to the break route). Updated (named here): break-route tests that assert Take is a silent append (`tests/break-route*.test.ts`), only the Take assertions.

## Part 2 — Quitting ends a running break

Form: full

Rules (owner decision 2):
- New `src/server/break-shutdown.ts`: `endRunningBreaks(now)`: for every teaching chat whose latest break is `taken` with no `break-ended`, append a `break-ended` marker (`breakMs = now - takenAt`). Its content is `""` when a teacher reply was written after the `break-taken` marker; otherwise the quit note below (it rides the learner's next input). Synchronous writes through the chat store; one failing chat never stops the others.
- `instrumentation.ts` (`register`, nodejs runtime): on `SIGTERM` and `SIGINT` run `endRunningBreaks(Date.now())`, then let the process exit as before (Electron's `killServer` sends `SIGTERM`, then `SIGKILL` after 3 s). At startup run it once, so a break left running by a crash or force quit also ends (with the startup time).
- Emit `record-changed` per changed chat.
- Text (**confirmed** 2026-11-27, verbatim), the quit note: `[Session note] The learner closed the app during a break and is back now. Re-orient them in one line (where we are, what's next), then continue teaching.`

Tests: new `tests/break-shutdown.test.ts` (taken break → ended with breakMs; reply after take → empty content, else quit note; skipped/ended/no breaks untouched; practice chats untouched; one throwing chat does not stop the rest), new `tests/break-shutdown-register.test.ts` (signal handler and startup sweep call it).

## Part 3 — Compact during the break when it will soon be due

Form: full

Rules (owner decision 3, 2026-11-27): a taken break is the learner's time away, so compaction work that would otherwise hit soon after they return is done during the break.
- `BREAK_COMPACTION_FACTOR = 0.7` (`src/server/compaction.ts`): during a taken break, compaction starts once the projected context is above 70 % of the compaction threshold (`thresholdTokens`), instead of above 100 %.
- "During a taken break" = the chat's latest break is `taken` with no `break-ended` (`breakState(...).latest?.outcome === "taken"`, `src/core/breaks.ts`).
- `kickCompaction` (and the threshold check inside `maintain` / `ensureCompacted` that it runs) takes an optional `thresholdFactor` (default 1). The post-turn kick in `src/server/chat-handler.ts` (the `onFinish` tail) passes `BREAK_COMPACTION_FACTOR` when the chat is in a taken break; so the return turn written at Take (Part 1) is followed, still during the break, by a compaction when the context is above 70 % of the threshold. Below 70 % nothing happens. Outside a break the factor stays 1 (unchanged behaviour). A due unit cut or pass cut runs as today regardless of size.
- No text changes.

Tests: new `tests/break-compaction.test.ts` (taken break + context at 75 % of the threshold → compaction runs after the return turn; at 60 % → none; no break at 75 % → none; ended or skipped break at 75 % → none; at 105 % outside a break → runs as today).

## Verification

- Gates per part; build + install as `after_plan`.
- Hand check: take a break → behind the break the teacher's re-orientation appears (check after Continue); Continue shows it with no wait. Take a break, quit the app (Cmd+Q), reopen → no break screen, lesson ready.

## Status per part

- Part 1: **green** 2026-11-27 (build-review/20261127-171007-027-part-1, full, 4 rounds). Open: a failed Continue sets the break error but BreakScreen does not show it; Continue while the return turn runs saves the record beside the running turn (possible write race, unchecked); `prepareUnitCutDuringBreak` now unused but still exported.
- Part 2: **green** 2026-11-27 (build-review/20261127-175056-027-part-2, full, 5 rounds). The signal handlers call `process.exit(0)` after the sweep.
- Part 3: **green** 2026-11-27 (build-review/20261127-180744-027-part-3, full, 5 rounds). The chat-handler wiring of the break factor is not covered by a test (the kick is skipped under NODE_ENV=test).
- after_plan: build + install ok 2026-11-27 ~18:40 (plans 024–027).
