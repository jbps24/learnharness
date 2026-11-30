# 036 — Keep going continues the lesson

Status: **done** 2026-11-30. Part 1 green (build-review/20261130-100900-036-part-1, full, 1 round). Built; install waits for the app to quit.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 035; re-locate by symbol name.

## What this fixes

In the SpeechSignalProcessing lesson the teacher offered a break (`suggest_break`, "End your turn now"). The learner pressed **Keep going**: only a `break-skipped` marker was saved, and nothing happened until the learner wrote "start the next question" two minutes later.

Cause: by design (plan 002, choice 6) a plain Skip is a silent, UI-only append in `app/api/chats/[id]/break/route.ts`. The teacher is never told, and it had already ended its turn with the offer, so no turn runs. Only Skip of a one-more-question offer (plan 011) starts a teacher turn (`break-skip-one-more`).

Outcome: Keep going on any break offer starts a teacher turn that carries on teaching from where it stopped, without mentioning the break. Owner decision (2026-11-30): the note text below ("continue, no mention").

## Part 1 — Keep going starts a teacher turn
Form: full

**Goal.** Skip ("Keep going") of a plain break offer saves the `break-skipped` marker plus a hidden session note and starts a teacher turn, the same way Skip of a one-more-question offer does today.

**Rules.** Tests first and locked. New test files and new helpers only (do not reuse existing test fixtures or helpers). Existing tests keep passing unchanged, except the two in `tests/break-route.test.ts` named under Tests, whose plain-skip expectations change.

**Changes**
- `src/core/input-events.ts`
  - New input `{ type: "break-skip"; toolCallId: string }` in the chat input union, next to `break-skip-one-more`, with a parse case like `break-skip-one-more`'s (missing or empty `toolCallId` → `ChatInputError("break-skip input requires toolCallId")`).
  - New constant, exact text:
    `KEEP_GOING_NOTE_TEXT = "[Session note] The learner chose to keep going instead of taking the break. Continue teaching from where you stopped. Don't mention the break."`
  - `inputAppends` case `break-skip`: compute `latest` exactly as the `break-skip-one-more` case does (`breakState(record.messages, record.sideChats, breakTimings(breaks), breaks.enabled, _now).latest`). If `!latest || latest.outcome !== "pending" || latest.toolCallId !== input.toolCallId || isOneMoreQuestionOffer(record.messages, input.toolCallId)` → `ChatInputError("No break offer is open.")` (a one-more-question offer goes through `break-skip-one-more`). Otherwise return exactly `[newBreakSkippedMessage(input.toolCallId, _now), newBreakNoteMessage("keep-going", KEEP_GOING_NOTE_TEXT, undefined, _now)]` (the skipped marker without `oneMoreQuestion`).
- `src/core/native-messages.ts`: the `kind` union of `newBreakNoteMessage` gains `"keep-going"`. `breakState` (`src/core/breaks.ts`) only reacts to `window` and `escalation` notes, so the clock, window and re-offer rules stay as they are; do not change `breaks.ts`.
- `app/api/chats/[id]/break/route.ts`: every Skip of a pending offer runs `handleChatInput(id, { type: isOneMoreQuestionOffer(chat.messages, input.toolCallId) ? "break-skip-one-more" : "break-skip", toolCallId })`, returns a non-ok response as is, and otherwise drains the stream (`void res.arrayBuffer().catch(() => undefined)`) and returns `{ ok: true }`, like Take. The silent `newBreakSkippedMessage` append path is removed (and its now-unused import). Guards unchanged: 404 unknown chat, 409 `"A turn is running."` while a turn runs, 400 `"No break offer is open."` unless the latest suggestion is pending with that `toolCallId`. Update the file's header comment: Skip is no longer silent; a plain Skip runs `break-skip`, a one-more-question Skip runs `break-skip-one-more`.
- No client change: `answerBreak("skip", …)` in `components/chat.tsx` already posts to the route.
- `docs/architecture.md`, section "Take or Skip" (step 4 of the break flow): replace "Skip appends a UI-only `break-skipped` marker; the teacher is not told." with: Skip runs the `break-skip` input (plan 036): the `break-skipped` marker plus a hidden `break-note` (`kind: "keep-going"`, "continue teaching from where you stopped, don't mention the break") and starts a teacher turn. Keep the one-more-question sentence as the variant of Skip it is.
- `CONTEXT.md`, entry "Break suggestion": add one sentence: "Keep going lets the teacher carry on at once, without mentioning the break."
- `plans/002-learning-breaks.md` stays unchanged (history).

**Tests**
- New `tests/break-skip-input.test.ts` (input level):
  - parsing `{ type: "break-skip" }` without `toolCallId`, or with `""` → `ChatInputError` with `"break-skip input requires toolCallId"`;
  - no pending offer, a wrong `toolCallId`, or an offer already taken → `ChatInputError("No break offer is open.")`;
  - a pending offer whose `suggest_break` call has `oneMoreQuestion: true` → `ChatInputError("No break offer is open.")`;
  - a pending plain offer → exactly two appends: a `break-skipped` marker with `details.toolCallId` equal to the id and no `oneMoreQuestion: true`, then a `break-note` with `details.kind === "keep-going"` and `content === KEEP_GOING_NOTE_TEXT`; both timestamps equal the given now;
  - after those appends, `breakState(...).latest.outcome === "skipped"`, `skipsInRow` is one more than before, and `nextOpenAtMs` equals the learning time at the skip + 20 min (the existing re-offer rule);
  - `toLlmMessages` of the result carries the keep-going note as user text and drops the `break-skipped` marker.
- `tests/break-route.test.ts`, the two tests whose expectations change:
  - "appends break-skipped and emits record-changed on Skip": still 200 `{ ok: true }`, `record-changed` emitted, one `break-skipped` marker, `outcome: "skipped"`; now also one `break-note` with `kind: "keep-going"` after it.
  - "starts one teacher turn with break-note on skip of one-more-question offer, and no turn on plain skip": the plain-skip half now expects exactly one teacher turn whose model context ends with the keep-going note text, and exactly one `break-skipped` marker; rename the test to say both skips start one turn.
- New route tests (new file `tests/break-skip-route.test.ts`): plain Skip while a turn runs → 409 `"A turn is running."` and nothing appended; Skip after Take → 400 `"No break offer is open."`; plain Skip does not call `prepareUnitCutDuringBreak`; one-more-question Skip still appends `break-skipped` with `oneMoreQuestion: true` and the `one-more-question` note (not the keep-going note).

**Hand check (installed app).** In a teaching lesson ask "can I have a break?"; when the card shows, press **Keep going** → the composer returns, the divider reads "Break skipped", and a teacher turn starts by itself and continues the lesson without mentioning the break. A one-more-question offer's "Answer it first" still poses the question.
