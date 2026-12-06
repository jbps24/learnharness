# 045 — Manual reset for the learning timer

Status: **done** 2026-12-06, Parts 1 (full) and 2 (light) green; installed as LearnHarness Local 2026-12-06.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

The learning timer is the "N min" under the composer, in `components/stats-bar.tsx`. Today it restarts only on its own: after a finished break (`break-ended` marker), or after the learner has been away for the reset time. The owner wants a manual reset: hovering the timer opens a small card with two options, Hide/Show timer and Reset timer.

The clock is not stored anywhere. `learningClock` / `replayClock` in `src/core/breaks.ts` work it out by replaying the transcript, and the same replay drives the break offers (`foldBreakState`, `breakState`, `breakNotesFor`). So the reset is a new transcript marker, `clock-reset`, that forces the same restart as `break-ended`.

## Owner decisions (2026-12-06)

1. A reset restarts the clock **and** the break schedule: the clock reads 0 min, and the next break window opens one full interval later, as after a finished break. The reset is stored in the session transcript, so it survives a reload and also applies on the server.
2. The card sits directly above the timer and has two rows: "Hide timer" (or "Show timer" while the timer is hidden) and "Reset timer". It opens on hover or on a keyboard (focus-visible) focus. It stays open while the pointer moves from the timer into the card and closes when the pointer leaves both. Clicking a row runs its action and closes the card.
3. Reset happens at once, with no confirmation.
4. Clicking the timer itself does nothing; only the card's rows act. The Show/Hide text swap on hover goes away.
5. The marker is neither sent to the model nor rendered in the transcript; the teacher is not told about the reset.
6. A pending break offer stays pending after a reset. A reset clears only an open break window, the skip count and the next-open time, the same as the existing reset path in `foldBreakState`.
7. Reset is allowed while a turn runs. `persistTurn` re-reads the record before it saves, so the append survives, the same as Continue's silent `break-ended` append.
8. A reset that fails leaves the clock as it was, with no error shown.

## Part 1 — The `clock-reset` marker and its route
Form: full

**Goal.** A `clock-reset` marker in a teaching chat's transcript restarts the learning clock and the break schedule at the marker's timestamp. `POST /api/chats/[id]/clock-reset` appends one.

**Rules.** Tests first and locked. New test files only, with new helpers (do not reuse existing test fixtures); existing tests keep passing unchanged. Decisions copied from above: a reset restarts the clock and the break schedule (next window one full interval after the reset); the marker is not sent to the model and renders nothing; a pending break offer stays pending; reset is allowed while a turn runs.

**Changes**
- `src/core/native-messages.ts`:
  - Add `"clock-reset"` to the `LhMarkerMessage.customType` union.
  - New `export function newClockResetMessage(now: number = Date.now()): LhMarkerMessage`, modelled on `newBreakEndedMessage`: `id: newMessageId()`, `role: "custom"`, `customType: "clock-reset"`, `content: ""`, `display: false`, `details: {}`, `timestamp: now`. Export it through `src/core` the same way `newBreakEndedMessage` is.
  - `nativeInputCause`: `clock-reset` goes in the **neutral** list (not learner), so it never declines a pending break offer and does not count as learner activity.
  - The model projection (the marker loop near the `break-ended` skip, around line 915): skip `clock-reset` always.
- `src/core/view.ts`: the `clock-reset` case renders nothing, next to the break markers.
- `src/server/unit-cut.ts` `withoutMarkers`: exclude `clock-reset` from the summarized messages, as `break-ended` is.
- `src/core/breaks.ts` `replayClock`: on a message with `role === "custom" && customType === "clock-reset"`, call `act(m.timestamp, true)` and set `reset = true` for that visit. `trigger` stays unchanged. Nothing else in the file changes: the existing `v.reset` branch of `foldBreakState` then clears the window, `skipsInRow` and `oneMoreSkip`, and sets `nextOpenAtMs` back to the first opening.
- New `app/api/chats/[id]/clock-reset/route.ts`, `POST`, following `app/api/chats/[id]/break/route.ts`:
  - Unknown chat → 404 `{ error: "Unknown chat" }`.
  - Practice chat (`chat.kind === "practice"`) → 400 `{ error: "Practice chats have no learning clock." }`.
  - Otherwise: `stores.chatStore.saveMessages(id, [...chat.messages, newClockResetMessage(Date.now())])`, `emit("record-changed", { chatId: id })`, and return `{ ok: true }` (200). There is no running-turn guard.
- Any other exhaustive `switch` or list over `customType` that typecheck or an existing test flags gets the same "nothing / neutral" treatment as `break-ended`'s silent case.

**Tests.** New file `tests/clock-reset.test.ts`, with its own helpers that build an `LhMessage[]` transcript (a user message at t, an assistant reply, then the marker):
- `learningClock` with a learner message at t0, a reply, and a `clock-reset` at t0 + 30 min. At now = reset + 1 min, `learningMs` is 60 000 and `startedAt` is the reset time. At now = the reset time, `learningMinutes` is 0.
- Break schedule: with interval 45 min, learner messages from t0 that run past 40 min, and a reset at t0 + 40 min, `breakNotesFor` (enabled, probe done) gives no window note at t0 + 50 min, and does give one once learning time since the reset reaches 45 min (with activity continuing).
- An open window (a `break-note` of kind window) followed by a reset → `breakState(...).window` is `null`, and `skipsInRow` is 0.
- A pending suggestion (an ok `suggest_break` result) followed by a reset → `breakState(...).latest.outcome` is still `"pending"`.
- `nativeInputCause` of the marker is `"neutral"`. The model projection of a transcript with the marker has no message for it.
- `newClockResetMessage(123)` has the shape above.
- Route test (new file `tests/clock-reset-route.test.ts`, in the style the repo already uses for route tests, with new helpers): an unknown id → 404; a practice chat → 400; a teaching chat → 200 `{ ok: true }`, the record ends with one `clock-reset` marker, and a `record-changed` event is emitted for that chat id.

## Part 2 — The hover card on the timer
Form: light

**Goal.** Hovering (or keyboard-focusing) the timer opens a card with "Hide timer"/"Show timer" and "Reset timer". The timer itself no longer toggles anything.

**Rules.** Tests first and locked. New test files with new helpers; existing timer tests are updated only where they assert the old hover-swap or click-toggle behaviour. Decisions copied from above: the card sits directly above the timer; its rows are "Hide timer" (or "Show timer" while hidden) and "Reset timer"; it opens on hover or on a keyboard (focus-visible) focus, stays open while the pointer moves from the timer into the card, and closes when the pointer leaves both; clicking a row runs the action and closes the card; reset needs no confirmation; a click on the timer does nothing; a failed reset shows no error.

**Changes**
- `components/stats-bar.tsx`, the `learningMinutes !== undefined` block:
  - One wrapper element (`relative`) holds the timer button and the card, with `onMouseEnter` / `onMouseLeave` on the wrapper, so the pointer moving from the timer into the card keeps it open. The card is `absolute bottom-full` with no gap between it and the timer (any visual spacing is padding inside the wrapper or card, never margin), in the card style the bar's existing dropdown panel uses.
  - The timer face always shows `${learningMinutes} min`, or `<ClockIcon className="size-3.5" />` while hidden. Its `onClick` does nothing. Keep `data-testid="learning-minutes"`. The aria-label becomes `Learning time ${learningMinutes} min` (visible) / `Learning time hidden` (hidden).
  - Row 1, `data-testid="learning-time-toggle"`: "Hide timer" while visible, "Show timer" while hidden. It uses the existing `writeLearningTimeHidden` / `setLearningTimeHidden` from `components/learning-time-visibility.ts`, then closes the card.
  - Row 2, `data-testid="learning-time-reset"`: "Reset timer", rendered only when `chatId` is set. It calls `fetch(`/api/chats/${chatId}/clock-reset`, { method: "POST" })`, ignores a failed result (`.catch(() => {})`), and closes the card. The clock updates through the existing `record-changed` reconcile in `components/chat.tsx`.
  - Keyboard: a focus-visible focus on the timer opens the card (keep the existing pointer-vs-keyboard focus logic, so a mouse click never opens it through focus). Tab moves into the rows. Escape closes the card. Focus leaving the wrapper closes it.
- Update the existing tests that assert the old hover swap ("Show"/"Hide" text on the timer) or the click toggle: `tests/learning-time-toggle.test.tsx`, `tests/learning-time-focus-visible.test.tsx`, `tests/render-learning-minutes.test.tsx`, `tests/breaks-ui-mutants.test.tsx`.
- Docs:
  - `docs/architecture.md`, item 1 "Clock": after "or a `break-ended` marker, resets it", add "or a `clock-reset` marker (the learner's manual reset, `POST /api/chats/[id]/clock-reset`), resets it". Item 7 "Learning minutes": add one sentence: "Hovering or focusing the minutes opens a card with Hide/Show timer and Reset timer; Reset appends a `clock-reset` marker, which restarts the clock and the break schedule."
  - `CONTEXT.md`, **Learning time**: end the definition with ", and so does the learner resetting the timer by hand."

**Tests.** New file `tests/learning-time-card.test.tsx` (render `StatsBar` with `learningMinutes={12}` and a `chatId`, with `fetch` stubbed in the test):
- Before hover there is no card; the timer shows "12 min".
- `mouseEnter` on the wrapper shows "Hide timer" and "Reset timer"; the timer still shows "12 min".
- `mouseLeave` from the wrapper closes the card. Moving from the timer into the card (both inside the wrapper) keeps it open.
- Clicking "Hide timer" hides the minutes (clock icon), writes `lh.learning-time-hidden = "1"`, and closes the card; on the next hover the row reads "Show timer".
- Clicking "Reset timer" posts once to `/api/chats/<chatId>/clock-reset` with method POST and closes the card. A rejected fetch throws nothing.
- Without `chatId`, the card has only the hide/show row.
- Clicking the timer button changes nothing: no toggle, and no fetch.
- A keyboard focus (focus-visible) on the timer opens the card; Escape closes it.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`.

## Status per part

| Part | Status |
|---|---|
| 1 `clock-reset` marker + route | green (full), build-review/20261206-140709-045-part-1 |
| 2 Hover card on the timer | green (light) after one `--issue` round, build-review/20261206-151823-045-part-2; the round reverted a fixer edit to tests/antigravity-resume.test.ts that had broken the resume test |
| Build and install | installed /Applications/LearnHarness Local.app 2026-12-06 15:28 (beside the fork release) |
