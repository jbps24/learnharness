# 046 — Draw the last 5 exchanges on open

Status: **done** 2026-12-06, Part 1 green (light) after two `--issue` rounds; installed with 047.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

Opening a session draws only its newest part (plan 003, `src/core/drawn-history.ts`). That part is chosen by size: about 270 KB of the newest messages (`DRAWN_BUDGET`), extended back to a clean boundary. If less than a quarter budget would be left above it (`SMALL_REST`), the whole session is drawn. On a long lesson, 270 KB is dozens of exchanges. The owner says older exchanges are almost never read again, so the default should be much shorter.

The cut stays render-only. The client still receives the whole session, because the learning clock, break schedule, plan map, Find and the unit/compaction logic read the full transcript.

## Owner decisions (2026-12-06)

1. On open, the view draws the **last 5 exchanges**, whatever their size.
2. **Show earlier** draws the 5 exchanges before the current start. **Show all** is unchanged.
3. The small-rest rule is dropped. Exactly 5 exchanges are drawn, and the "Earlier history" divider appears whenever anything lies before them.
4. Only drawing changes. The server still sends the whole session, and Find, `lh:draw-to-message` and `DRAW_STATUS_MIN` ("Drawing earlier history…") are unchanged.

**Exchange (definition for this plan).** The existing clean boundaries from `drawnBoundaries` are kept unchanged. Index 0 is always one; index `b` is one when `messages[b − 1]` is a learner input and no tool call before `b` still waits for its result. An exchange is the stretch from one boundary to the next, or to the end. So the drawn history still starts right after one of the learner's inputs: the top exchange opens with the teacher's reply, and the input that started it is above the divider. This is how the cut has worked since plan 003.

## Part 1 — Count exchanges instead of size
Form: light

**Goal.** `initialDrawnStart` returns the start of the 5th-newest exchange, and `showEarlierStart` the start of the 5th exchange above the current start. Size no longer matters for either.

**Rules.** Tests first and locked. New test file with new helpers (do not reuse existing test fixtures). Existing tests are changed only where they assert the old budget or small-rest rule. Decisions copied from above: 5 exchanges on open; Show earlier draws 5 more; no small-rest rule; drawing only; Find, `lh:draw-to-message` and `DRAW_STATUS_MIN` are unchanged; the boundaries are those of `drawnBoundaries`, unchanged.

**Values.** `DRAWN_EXCHANGES = 5`, exported from `src/core/drawn-history.ts`. `DRAWN_BUDGET` and `SMALL_REST` are removed. `DRAW_STATUS_MIN = 82_944` and `messageSize` stay.

**Changes**
- `src/core/drawn-history.ts`:
  - `drawnStartBefore(messages, end)`: let `B` be the boundaries with `0 < b < end` (ascending; index 0 is **not** counted, because the stretch before the first learner input is not an exchange). Return `B[B.length − DRAWN_EXCHANGES]` when `B.length > DRAWN_EXCHANGES`, otherwise `0`. Return `0` for `end <= 0`. Compute `drawnBoundaries` once per call, as today. (Corrected 2026-12-06: the first version counted index 0, which contradicted the test list below; the test list is the intent.)
  - Remove `DRAWN_BUDGET`, `SMALL_REST` and the size walk. `rangeSize` stays for `drawStatusNeeded`.
  - Update the file's header comment.
  - `initialDrawnStart`, `showEarlierStart`, `drawnStartForTarget`, `drawStatusNeeded`, `startId`, `startIndex` and `drawnPartFilter` keep their signatures and code.
- `components/earlier-history-divider.tsx`: change only the doc comment's "one more budget-step" to "five more exchanges".
- Existing tests that assert the size budget or the small-rest rule (`tests/drawn-history.test.ts`, `tests/drawn-history-view.test.tsx`) are rewritten to the exchange rule. Every other assertion in them stays.
- Docs:
  - `docs/architecture.md`, section "Drawn history": replace "(about 270 KB of newest content, extended back to just after a learner input; a session within the budget, or with under a quarter budget of earlier history, is drawn whole)" with "(the newest 5 exchanges, `DRAWN_EXCHANGES`; an exchange runs from just after one learner input to just after the next; a session of 5 exchanges or fewer is drawn whole)". Replace "**Show earlier** (one more budget step)" with "**Show earlier** (5 more exchanges)".
  - `CONTEXT.md`, **Drawn history**: replace "the newest content up to a fixed budget, starting right after a learner input" with "the newest five exchanges, starting right after a learner input".

**Tests.** New file `tests/drawn-history-exchanges.test.ts`, with its own helper that builds a transcript of `k` exchanges (user text message → assistant text reply). With that helper, boundaries fall right after each user message.
- 0 messages → `initialDrawnStart` is 0.
- 1, 4 and 5 exchanges → 0 (drawn whole, no divider).
- 6 exchanges → the start is the boundary right after the 2nd user message, which is the 5th boundary from the end. With 12 exchanges it is the boundary right after the 8th user message.
- Size does not matter: 6 exchanges where each reply is 200 KB give the same start as 6 tiny ones. 6 exchanges where the earlier part is only a few bytes still cut (no small-rest rule).
- `showEarlierStart` with 12 exchanges, from the initial start, gives the boundary right after the 3rd user message. From that start, it gives 0 (only 3 exchanges are left above). From 0, it gives 0.
- A transcript where a question tool call is answered several messages later (an unclean stretch) counts only the clean boundaries. The window can then cover more than 5 user messages, but never 5 exchanges split mid-call.
- `drawStatusNeeded` with `DRAW_STATUS_MIN` behaves as today: true for a range ≥ 82 944 characters, false below.
- `DRAWN_EXCHANGES === 5`.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh` (installs `LearnHarness Local` beside the fork release).

## Status per part

| Part | Status |
|---|---|
| 1 Count exchanges | green (light), build-review/20261206-163024-046-part-1; two `--issue` rounds: the Changes formula first counted index 0, contradicting the test list (corrected); then three locked-test values ruled test-wrong |
| Build and install | installed with plan 047 |
