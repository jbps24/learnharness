# 048 — The drawn history stays short

Status: **done** 2026-12-06, Parts 1 and 2 green (light); installed as LearnHarness Local 2026-12-06 18:24.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

The owner's Regelungssysteme chat (840 messages) lags while an answer streams. Cause: `drawnBoundaries` (`src/core/drawn-history.ts`) treats a tool call without a result as open forever. A question posed just before a break and never answered (message 261, an `explain` call) therefore blocks every later boundary, and about 600 messages are drawn on every open. Plan 003 defines a boundary as unclean only when an earlier call has its `toolResult` at an index ≥ b, so a call that never gets a result must not block. The code deviates from that rule.

Measured on copies of that chat, one streamed answer (~17 s window):

| Drawn | DOM elements | Main thread busy | Timer card after hover |
|---|---|---|---|
| as is | 235,767 | ~14.5 s | mostly 0.8–1.4 s |
| 5 exchanges | 6,617 | ~3.5 s | ~17 ms |
| 15 exchanges | 21,688 | ~6 s | ~20 ms |
| 25 exchanges | 52,942 | ~10.5 s | 11–90 ms |

Removing the 43 side chats changed nothing. The drawn history also grows during a sitting, because nothing is un-drawn while the chat is open.

## Owner decisions (2026-12-06)

1. A tool call that never gets a result does not block the history cut.
2. Trim on send: each time the learner sends an answer or message while at the bottom of the chat, everything above the last 5 exchanges moves behind the "Earlier history" divider.
3. Never trim while the learner is scrolled up or while Find is open.
4. History the learner had drawn (scrolling up, Show earlier, Show all) is folded away again at the next send.
5. Never trim while a side question is open whose source message would be trimmed, or while "Drawing earlier history…" shows.

## Part 1 — An unanswered call does not block the cut
Form: light

**Goal.** `drawnBoundaries` follows plan 003's rule: index `b` is unclean only when a tool call before `b` has its `toolResult` at an index ≥ `b`.

**Rules.** Tests first and locked. New test file with new helpers (do not reuse existing test fixtures). Existing tests are changed only where they assert that a call without any result blocks later boundaries.

**Changes**
- `src/core/drawn-history.ts`, `drawnBoundaries`: collect the `toolCallId` of every `toolResult` in `messages` once, up front. Add a tool call to the open set only when its id is in that collection. Everything else stays. The function stays linear in the number of messages.

**Tests.** `tests/drawn-history-unanswered.test.ts`, with messages built as user text → assistant text pairs:
- An assistant message with a tool call that never gets a result, followed by a `break-taken` marker, a `break-ended` marker and 8 pairs: every index right after one of those 8 user messages is a boundary, and `initialDrawnStart` is the index right after the 4th of the 8 user messages.
- Two such unanswered calls at different places: same result for the 8 pairs after the second one.
- A call answered later still blocks: a call at index i whose result is at index j gives no boundary b with i < b ≤ j. The index right after the result is a boundary when the result is a learner answer.
- A session without tool calls gives the same boundaries as before: 0 and the index right after each user message except one at the very end.

## Part 2 — Trim the drawn history on send
Form: light

**Goal.** When a new learner input lands while the view is at the bottom, the drawn start moves forward to `initialDrawnStart`, with no visible jump, and the view keeps following the answer.

**Rules.** Tests first and locked. New test files with new helpers (do not reuse existing test fixtures). Existing tests are changed only where they assert that nothing is un-drawn while the chat is open. Decisions copied from above: trim on each send while at the bottom; never while scrolled up or while Find is open; history drawn by the learner is folded away at the next send; never while an open side question's source message would be trimmed, or while "Drawing earlier history…" shows.

**Values.** A send is a new newest learner input in `nativeMessages`: `inputCausesOf(messages)[i] === "learner"`, and the message is not a `break-taken`, `break-skipped` or `break-ended` marker. The inputs present at mount are not a send.

**Changes**
- `src/core/drawn-history.ts`:
  - `newestSendId(messages: readonly LhMessage[]): string | null`: the id of the newest send as defined above, or `null`.
  - `trimmedStart(messages: readonly LhMessage[], current: number, keepIds: readonly string[]): number`: let `next = initialDrawnStart(messages)`. Return `current` when `next <= current`, or when a message whose id is in `keepIds` has an index ≥ `current` and < `next`. Otherwise return `next`. It never returns less than `current`.
- `components/session-find.tsx`: new optional prop `onOpenChange?: (open: boolean) => void`, called when the dropdown opens and when it closes.
- `components/chat.tsx`:
  - Keep Find's open state in a ref, set through `onOpenChange`.
  - In a layout effect on `nativeMessages`: when `newestSendId` differs from the last one seen, remember it. Then trim if the scroll context's `isAtBottom` is true, Find is closed and `drawingEarlier` is false. `keepIds` holds the source message id of the open side question, if any. A send seen while a condition fails is not trimmed later; the next send checks again.
  - A trim keeps the distance to the bottom: after the commit, `scrollTop = scrollHeight − clientHeight − distance before`. It does **not** call `stopScroll()`, so the follow and the stop at the answer's start (plan 029) work as before.
  - Update the comment "Nothing un-draws while this lives".
- Docs:
  - `docs/architecture.md`, section "Drawn history": replace "nothing un-draws while the `Chat` lives" with "a send at the bottom trims it back to the newest 5 exchanges (`trimmedStart`; not while Find is open, nor past the source of an open side question)". Add: "A tool call that never gets a result does not block a boundary."
  - `CONTEXT.md`, **Drawn history**: replace "plus whatever the learner draws above it and everything that arrives while the session stays open" with "plus whatever the learner draws above it and everything that arrives, until the next send at the bottom trims it back".

**Tests.**
- `tests/drawn-history-trim.test.ts` (12 user → assistant pairs):
  - `trimmedStart` from 0 gives `initialDrawnStart`. From a start beyond it, it gives that start unchanged.
  - A `keepIds` message between `current` and the new start leaves `current` unchanged. One before `current`, or at or after the new start, does not prevent the trim. An unknown id does not either.
  - `newestSendId` is `null` for `[]`, the newest user message for text, and the answer's `toolResult` for an answered question. It skips `break-taken`, `break-skipped`, `break-ended`, `clock-reset` and subagent-steer messages.
- `tests/drawn-history-trim-view.test.tsx` (render `Chat` with new helpers and 12 exchanges):
  - After Show all, a new user message arriving at the bottom leaves only the newest exchanges drawn, and the divider is back.
  - With `isAtBottom` false, nothing is trimmed. With Find open, nothing is trimmed. Once Find is closed, the next send trims.
  - A new assistant message alone trims nothing. Mounting trims nothing beyond the normal opening cut.
  - The distance to the bottom is the same before and after a trim, and `stopScroll` is not called by it.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh` (installs `LearnHarness Local` beside the fork release). Afterwards, measure a streamed answer on a copy of the Regelungssysteme chat again and record the numbers here.

## Status per part

| Part | Status |
|---|---|
| 1 Unanswered call | green (light), build-review/20261206-173831-048-part-1 |
| 2 Trim on send | green (light) after one `--issue` round (the scroller was read on every render; now only on a send), build-review/20261206-181622-048-part-2 |
| Build and install | installed /Applications/LearnHarness Local.app 2026-12-06 18:24 |
| Measurement after install | unmodified copy of the chat: 6,594 DOM elements on open, main thread busy ~3.3 s of ~17 s, timer card 5–40 ms, idle ~0. With 25 exchanges drawn, a send trims 52,790 elements to 8,709 (new answer included) |
