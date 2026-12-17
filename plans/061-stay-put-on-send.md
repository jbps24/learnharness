# 061 — The lesson stays put on send; a bar shows the answer is coming

Status: **done** 2026-12-17 (Part 1 light, Part 2 full); both parts green, LearnHarness Local built and installed.

## Starting a session on this plan

1. Until the Status line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Texts marked verbatim are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Re-locate code by symbol name.

## Context

When the learner sends from the bottom of a lesson, the transcript follows the new rows down (`use-stick-to-bottom`), and a streaming answer is followed until its first line reaches the top (plan 029, `useTurnStop` in `components/reading-position.ts`). The owner finds the movement on send disorienting ("it jumps to the very end, sometimes I can't see the THINKING… line anymore"). From now on the view does not move on send; a bar above the composer shows that an answer is being prepared; when the answer appears, the view moves once, smoothly, to its first line.

## Owner decisions (2026-12-16)

1. **On send** the view stays exactly where it is.
2. **Bar:** a slim floating line right above the composer / question dock shows the turn is being worked on. The `⠋ THINKING…` / `⠋ EVALUATING…` line moves from the transcript into this bar; the transcript no longer shows it.
3. **Answer appears:** the view always moves to the answer's first line, also when the learner scrolled elsewhere while waiting. For a streaming provider this happens when the answer's first row appears (not when it is complete).
4. **Motion:** a smooth scroll.
5. **Typing:** today's behaviour stays (at the bottom, the text moves up as the composer grows), but it stops once the newest answer's first line reaches the top, so the learner can always start reading that answer; past that point the composer covers the lower lines.

## Part 1 — The working bar above the composer

Form: light

Result: **green** 2026-12-17, run build-review/20261217-143913-061-part-1 (12 min, 1 round).

Texts (verbatim): the bar shows `PendingTurnIndicator` unchanged (`THINKING…`, or `EVALUATING…` while a submission is evaluated, with the braille spinner).

Changes:
- **`components/chat.tsx`, transcript:** remove `{(status === "submitted" || turnInFlight) && <PendingTurnIndicator evaluating={evaluating} />}` from the transcript column. Nothing else in that block changes (compacting line, Retry, errors stay).
- **`components/chat.tsx`, `DockOverlay`:**
  - New prop `working: { evaluating: boolean } | null`. `Chat` passes `{ evaluating }` while `status === "submitted" || turnInFlight` (the same condition the transcript used), otherwise `null`.
  - When `working` is set, render `<div data-testid="turn-working-bar" role="status" aria-live="polite">` holding `<PendingTurnIndicator evaluating={working.evaluating} />`.
  - Position: absolutely placed directly above the dock (above the queued-steer lines and the reading-thinking field when they show), aligned with the dock shell's left edge plus `pl-4`, `pb-1`, no background, `pointer-events-none`. It must not change the dock's measured height: `reportDockReserve` and the dock spacer do not grow when the bar appears.
  - It shows over both the composer and the question dock, and stays visible wherever the transcript is scrolled.

Tests (new `tests/turn-working-bar.test.tsx`):
- `DockOverlay` with `working: { evaluating: false }` renders `turn-working-bar` containing `THINKING…`; with `{ evaluating: true }` it contains `EVALUATING…` and not `THINKING…`; with `null` there is no bar.
- The transcript column no longer contains `THINKING…` while a turn is submitted / in flight; the bar does.
- The dock reserve reported while the bar shows equals the reserve without it.
- `tests/submission-evaluation-indicator.test.tsx` keeps passing unchanged (it renders `PendingTurnIndicator` directly).

## Part 2 — Stay put on send, move to the answer, typing stops at the answer start

Form: full

Result: **green** 2026-12-17, run build-review/20261217-145138-061-part-2 (66 min, 5 rounds, ruling applied).

Rules:
- **Turn start** (the learner's send, or a server turn the view attaches to: return, wake, `break-continue`, a turn running at mount): the view does not move. `useTurnStop` arms with the assistant ids drawn at that moment (whether or not the view is at the bottom) and calls the scroll context's `stopScroll()` so `use-stick-to-bottom` does not follow the new rows. The learner's message row and the answered card appear below without moving the view. The existing dock-exit floor (`dockExitFloor`) keeps the viewport still when the dock shrinks after send.
- **Answer appears:** the first new assistant message (not in the armed set; re-found on every record change, so the record's `msg_…` copy replaces a local id) whose row `answerRowOf(id)` is drawn triggers one smooth scroll that puts the row's top 16 px (`READING_TOP_GAP`) below the scroller's top, then disarms and dispatches `lh:reading-position-rest`. This happens always, also when the learner scrolled during the wait. The rest of the answer writes below; the view does not follow it. If the row is too near the end to reach the top, the scroll ends at the bottom (browser clamp).
- **Armed past the turn's end:** as in plan 032, an answer that arrives in one piece right before the turn ends (agy) still triggers the move. A new turn replaces a still-armed one.
- **Smooth scroll:** `scrollSessionTarget(target, scope, context, behavior = "instant")` gets the optional `behavior`; the answer move passes `"smooth"`. All other callers keep `"instant"`.
- **Typing:** while no turn is running, the view follows the bottom (`isAtBottom`) and the dock grows (typing, `dockReserve` rising), today's follow stays, but when the row of `newestAnswerStartId(nativeMessages, turns)` would go above the scroller's top + 16 px, the view holds that row at top + 16 px and calls `stopScroll()`. The dock then covers the lower lines. Shrinking the dock afterwards does not move the view. Without a drawn newest answer row, typing behaves as today.
- **Unchanged:** landing on open, the first-paint landing (`initialAnswerStartId`), hash arrival targets, Continue landing, and the dock rule (folded bar while resting above the bottom, opens at the bottom).

Tests:
- New `tests/reading-position-stay-put.test.tsx` (layout mocked, new helpers):
  - at the bottom, a send: `scrollTop` is unchanged while the learner's row and the pending turn are added and the dock shrinks;
  - when the answer's first row appears, one smooth `scrollTo` puts it at top + 16 px; later growth does not move the view;
  - the learner scrolls during the wait: the move still happens;
  - an answer that arrives in one piece after `turnRunning` turned false still moves the view once; the record id swap does not move it a second time;
  - a server turn (`turn-started`) behaves the same as a send;
  - typing at the bottom: the view follows the growing dock until the newest answer's first row reaches top + 16 px, then holds; shrinking the dock does not move it; with no drawn newest answer, the follow is unchanged.
- Updated (they encode the old follow-until-stop rule): `tests/reading-position-live.test.tsx`, `tests/reading-position-burst.test.tsx`, the case "applies the stop point instead of the landing when a turn is running at mount" in `tests/reading-position-open.test.tsx`, and the case "folds to the bar after a stop above the bottom…" in `tests/reading-position-dock.test.tsx` (now: after the move to the answer). All other reading-position tests keep passing unchanged.

Docs (this part): `docs/architecture.md`, `### Reading position`: replace the **Stop point** and **Answer in one piece** bullets with the rules above (stay put on send, the working bar, the smooth move to the answer's first line, the typing hold); keep the landing, Continue, first-paint and Dock bullets.

## Verification

- Gates per part; build + install as `after_plan`.
- Browser check with the session's scroll harness (headless Chrome, fake keyless model, a copy of a real agy lesson): at the bottom, typing a 4-line and a 14-line answer and submitting leaves `scrollTop` unchanged; the bar shows `THINKING…` above the dock; when the answer appears, the view lands with its first line 16 px below the top.
- Hand check in the app: answer a question at the bottom of an agy lesson: nothing moves, the bar shows, then the view glides to the answer's first line.
