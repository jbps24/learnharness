# 032 — The answer-start stop also works when an answer arrives in one piece

Status: **approved** 2026-11-29.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged. The part carries its own texts and rules. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 031; re-locate by symbol name.

## What this fixes

Plan 029 stops the follow once the new answer's first row reaches the top. In the installed app (2026-11-29, SpeechSignalProcessing on Gemini 4 Hydrogen via agy) long answers still scroll to their end. Two gaps in `components/chat.tsx`, "Reading position":

1. **The stop is disarmed when the turn ends.** agy does not stream, so the whole answer comes in one burst (`message_start` → `message_end`). The turn ends a moment later, because the answer ends with a question (`explain`) and the learner's answer starts the next turn. The effect on `turnRunning` sets `turnStop.current = null` as soon as `turnRunning` is false. That happens while stick-to-bottom's smooth follow is still on its way down, before the row reaches top + 16 px. With the stop gone, the follow runs to the bottom.
2. **The stop watches a vanished row.** While live, the assistant message carries a local id (`components/session-core.ts`, the streaming slot `localId()`). When the record lands, that entry is replaced by the server's copy with its `msg_…` id. `turnStop.rowId` is set once (`??=`) and keeps the old id, so `answerRowOf` finds nothing and the stop can never fire.

## Owner decision (2026-11-29)

1. When an answer arrives in one piece, the view ends with the answer's first line 16 px below the top. If the follow passed that point within one frame, the view is put back to it.

## Part 1 — The stop survives the turn's end and the id swap

Form: full

Rules:
- The turn's armed stop (`turnStop`) is no longer cleared when `turnRunning` turns false. It stays armed until one of these happens:
  - it fires;
  - the learner scrolls (the follow lets go, `isAtBottom` false: their position wins, as today);
  - the follow comes to rest at the bottom without the row reaching the stop point, because the answer is shorter than the space above it (as today);
  - a new turn arms a fresh stop.
- The stop's row is found again on every record change. It is the first assistant message not in the turn's `known` set and present in `nativeMessages`. When the live entry (local id) has been replaced by the record copy (server id), the stop moves to the record copy.
- When the stop fires and the row's top is more than 16 px above the scroller's top + 16 px (the follow overshot within one frame), the view is put back so the row sits 16 px below the top (`landOnAnswerStart`). Otherwise it calls `stopScroll()` as today.
- Unchanged: the Continue landing, the landing on open (plans 029/030), the dock rule (folded bar while resting above the bottom, `lh:reading-position-rest`), and the rule that nothing moves when the learner was not at the bottom at turn start.
- Docs: in `docs/architecture.md`, `### Reading position`, add one sentence. The stop also applies to an answer that arrives in one piece (agy): it stays armed past the turn's end and follows the record's copy of the row.

Tests: a new `tests/reading-position-burst.test.tsx`, using new helpers only, with layout and the follow mocked.
- Whole answer, then the turn ends at once: the answer appears in one update, `turnRunning` turns false in the next frame, and the follow is still moving. The stop fires when the row reaches top + 16 px; `stopScroll` is called once, and the view does not end at the bottom.
- Id swap: the live row (local id) is replaced by the record copy (server id) before the row reaches the stop point. The stop fires on the record copy's row.
- Overshoot: in one frame the row jumps from below the stop point to 400 px above the top. The view is put back so the row sits 16 px below the top.
- Learner scroll after the turn's end, before the stop: no stop and no scroll.
- Short answer: the follow rests at the bottom, the row never reaches the stop point, and the stop disarms (a later record change does not move the view).

## Verification

- Gates; build + install as `after_plan` (quit LearnHarness first so the install can replace it).
- Hand check, on the agy model: answer a check that gets a long reply. The reply's first line ends 16 px below the top, and the dock is the folded bar until you scroll down.

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261129-164135-032-part-1, full, 1 round). The stop now lives in `useTurnStop` (`components/reading-position.ts`). Overshoot: a row above the scroller's top is landed back at 16 px; 0–16 px below the top is a plain stop. Open: the rest-at-bottom disarm is checked only after the turn ends; a stop whose row is never drawn keeps its per-frame check until the next turn or a learner scroll (cheap).
- after_plan: built, not installed (LearnHarness was running).
