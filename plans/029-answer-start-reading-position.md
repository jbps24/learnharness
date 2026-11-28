# 029 — A new teacher answer is read from its start

Status: **approved** 2026-11-28.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Every part carries its own texts and rules (the ladder hands each part only its own section). Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 028; re-locate by symbol name.

## What this fixes

The lesson transcript follows a streaming teacher answer to its last line (`use-stick-to-bottom`), so a long answer leaves the learner at its end and they scroll back up to read it. From now on the view stops once the answer's first line reaches the top of the screen, and opening a lesson or returning from a break lands on the newest answer's first line.

## Owner decisions (2026-11-28)

1. While an answer streams, the view follows only until the answer's first line reaches the top of the screen, then stops; the rest keeps writing below.
2. Opening a lesson, or pressing **Continue lesson** after a break, lands on the first line of the newest teacher answer (also when it was fully written while the learner was away).
3. The question dock keeps today's rule: a folded bar while the learner is not at the bottom, open once they scroll to the bottom.
4. Approach: keep `use-stick-to-bottom` and add a stop point (release the follow with the library's `stopScroll()`); the opening jump reuses `scrollSessionTarget` (`components/session-navigation.tsx`).

Calls made by Claude, accepted with the plan: learner scrolled up when an answer starts → nothing moves (as today); an answer shorter than the screen looks as today; the answer's start is the teacher's first transcript row of the turn, tool cards included; a turn woken by a finished job (figure, demo, PDF) is an answer too; scope is the lesson view `components/chat.tsx` (lessons and practice chats); side chats and `components/new-session.tsx` are unchanged.

## Part 1 — Where the newest answer starts

Form: light

Rules:
- New pure function in `components/transcript-rows.ts`: `newestAnswerStartId(messages, turns): string | undefined`, with `messages` the native record messages (`LhMessage[]`) and `turns` the chat's `TurnUsage[]` (`src/core/contracts/chat.ts`; `messageId` is the turn's first assistant message).
- Walk `turns` from the newest entry back; return the `messageId` of the first entry whose `messageId` is the id of an `assistant` message in `messages`. Entries whose message is missing (compacted away, aborted before writing) or is not an assistant message are skipped. None found → `undefined`.
- Examples: turns `[a1, a2]` with both in the record → `a2`; turns `[a1, gone]` → `a1`; `[]` → `undefined`; newest entry pointing at a `custom` message → the next older valid one.

Tests: new `tests/answer-start.test.ts` (the examples above; an assistant message after the newest turn's message that has no turn entry does not change the result).

## Part 2 — The reading position in the lesson view

Form: full

Rules (owner decisions 1–4):
- Stop point while streaming: when a teacher turn starts in `components/chat.tsx` (the learner's own send, or a server turn the view attaches to: return turn, wake turn, `break-continue`), the view remembers the turn's first assistant row (the first assistant transcript row that appears after the turn started; the learner's own message row is not it). While the view follows (stick-to-bottom engaged), as soon as that row's top is at or above the scroller's top + 16 px, call `stopScroll()` on the scroll context (`scrollContextRef`) and do no further automatic scrolling for that turn. The row stays where it is; the answer grows below it.
- The view was not at the bottom when the turn started → nothing changes (today's behaviour: no follow, no jump).
- The answer stays shorter than the space above the stop point → the stop is never reached; the view behaves as today.
- The learner scrolls during the turn → their position wins; the turn's stop is dropped.
- Landing on open: when the lesson view mounts (opened from the sidebar, reload, chat switch) and the record and `turns` are in, scroll so the row of `newestAnswerStartId(nativeMessages, turns)` (Part 1) sits 16 px below the scroller's top, via `scrollSessionTarget` (it releases the bottom follow first). A session-navigation arrival target (URL hash / `lh:drawn-to-message`) wins over this landing. `undefined`, or a row that is not drawn → today's bottom landing. A turn running at mount → the stop-point rule applies instead.
- Landing on Continue: when the break screen closes after **Continue lesson** (the `continue` post succeeded), the same landing as on open, once the record carrying the return turn is in.
- Dock: with the view resting above the bottom after a stop or a landing, the question dock shows its folded bar; it opens when the learner reaches the bottom. The growth mute (`growthAtRef`, the content `ResizeObserver` in the dock shell) must not keep the dock open after a stop.
- The scroll-down disc behaves as today (shown while not at the bottom).
- Docs: `docs/architecture.md`, new subsection `### Reading position` under "Conversations and turns" (after "Drawn history"): the stop point, the landing on open and on Continue, the hash precedence, the dock rule.

Tests: new `tests/reading-position-live.test.tsx` (layout mocked: the stop fires once the first assistant row reaches top + 16 px; not at bottom at turn start → no stop and no scroll; short answer → no stop; a learner scroll during the turn → no stop), new `tests/reading-position-open.test.tsx` (mount lands the newest answer start 16 px below the top; a hash target wins; no answer start → bottom; a running turn at mount → stop rule, no landing), new `tests/reading-position-break.test.tsx` (Continue → landing on the return turn's start), new `tests/reading-position-dock.test.tsx` (after a stop the dock is the folded bar; reaching the bottom opens it).

## Verification

- Gates per part; build + install as `after_plan`.
- Hand check: send an answer that gets a long reply: the view stops with the reply's first line at the top, the text keeps writing below, the dock is the folded bar until you scroll down. Reload the lesson: it opens on the newest reply's first line. Take a break, Continue: the return turn's first line is at the top.

## Status per part

- Part 1: **green** 2026-11-28 (build-review/20261128-135902-029-part-1, light, 1 round).
- Part 2: **green** 2026-11-29 (build-review/20261128-140410-029-part-2, full, 5 rounds; ~503 min of the wall time the Mac was asleep). Ruling: the dock test helper's ask options were plain strings; fixed to `{ label }` objects (test wrong). Open: the landing on open waits for the stats fetch (`turns`), so the view may paint at the bottom first and then jump; a row whose first element is a tool card is located by the card; a Continue landing with no answer after the break stays pending (harmless). Chat switch remounts the view (`key={chat.id}` in app/chat/[id]/page.tsx), so the landing runs per chat.
- after_plan: build + install ok 2026-11-29 (plans 028 + 029).
