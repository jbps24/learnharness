# 047 — Find searches the drawn history; scrolling up draws more

Status: **done** 2026-12-06, Parts 1 and 2 green (light).

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Context

Find (`components/session-find.tsx`, `src/core/find-text.ts`) searches the whole session, not only what is drawn. Measured on the owner's largest chat (1,955 messages, 8 MB): `findUnits` takes ~1.0 s and `findHits` 180–670 ms. `findUnits` is memoized on the applied query, so it runs again after every typing pause, and each pause blocks the page for 1.2–1.7 s.

Plan 046 draws only the last 5 exchanges on open, and **Show earlier** draws 5 more. This plan scopes Find to the drawn history. It also lets the learner reach earlier history by scrolling up, so the search grows as they scroll.

## Owner decisions (2026-12-06)

1. Find searches only the drawn history: the last 5 exchanges on open, plus whatever has been drawn above them since. When more is drawn (scrolling up, **Show earlier**, **Show all**, a navigation draw), Find covers it at once. An open search re-runs over the new part without the learner retyping.
2. Scrolling up draws more. When the learner scrolls upward and the "Earlier history" divider is in view, the 5 exchanges before it are drawn and the reading position is kept. This applies to all reading, not only while Find is open. The divider's **Show earlier** / **Show all** buttons stay.
3. The auto-draw fires **only on the learner's own upward scroll** (wheel, trackpad, touch, scroll keys, scrollbar drag). A divider that is already on screen at open, or that comes into view through a programmatic scroll (landing, Find placing a hit, the turn follow), draws nothing by itself.
4. While earlier history exists, the Find dropdown shows a hint line under the result count: `Searching the last N exchanges · scroll up to search further`. N is the number of drawn exchanges. With nothing earlier, there is no hint.

## Part 1 — Find covers the drawn history only
Form: light

**Goal.** Find's units, hits and highlights come only from the drawn history (plus the dock's pending question). Units are collected once per change of the drawn history or the session, not once per query. A hint names the scope.

**Rules.** Tests first and locked. New test files with new helpers (do not reuse existing test fixtures). Existing tests are changed only where they assert that Find searches undrawn history. Decisions copied from above: Find searches only the drawn history and covers newly drawn history at once; an open query re-runs without retyping; the hint line shows while earlier history exists and not otherwise; the hint's exact text is `Searching the last N exchanges · scroll up to search further` (N = drawn exchanges; `exchange` when N is 1).

**Changes**
- `src/core/drawn-history.ts`: new `export function drawnExchangeCount(messages: readonly LhMessage[], start: number): number`, the number of `drawnBoundaries(messages)` `b` with `b > 0` and `b ≥ start` (index 0 is not an exchange, the same counting plan 046 uses). It returns 0 for an empty session.
- `src/core/find-text.ts`:
  - `FindInput` gets `drawnStart?: number` (default 0, which means everything).
  - `findUnits` skips every native message whose index is `< drawnStart`, and every side thread whose source message index is `< drawnStart`. It skips them **before** extracting any text, so the cost scales with the drawn history. Plan-unit labels (`latestPlanUnits`) are still read from the whole native history, so a unit title stays correct. The dock's pending question is always included when `pendingQuestionVisible` is true.
- `components/session-find.tsx`:
  - The `units` memo depends on `open`, on whether a query is applied (`applied !== ""`, a boolean), on `messages`, `sideThreads`, `dock` and `drawnStart`. It does **not** depend on the query text. It passes `drawnStart` to `findUnits`.
  - Hits keep coming from `findHits(units, applied)`. The existing draw-back path in `show` stays for safety, although with scoped units every hit is drawn.
  - While `drawnStart > 0`, the dropdown shows the hint line (`data-testid="find-scope-hint"`) under the result count, using `drawnExchangeCount(messages, drawnStart)`.
- Docs: `docs/architecture.md`, section "Drawn history", gets one sentence: "Find searches only the drawn history (`findUnits` with `drawnStart`) and shows a scope hint while earlier history exists; drawing more extends it."

**Tests.**
- `tests/find-drawn-scope.test.ts`, with its own helper building 8 exchanges (user text "alpha k" → assistant text "reply alpha k" for k = 1..8), boundaries right after each user message:
  - `findUnits` with `drawnStart` = the boundary right after user 3 gives no unit whose source message index is below that boundary. `findHits(..., "alpha")` finds only matches in messages at or after the start.
  - With `drawnStart: 0` (or omitted) the result equals today's (every message searchable).
  - A side thread whose source message is before `drawnStart` gives no units. One whose source is drawn does.
  - A pending dock question is included whatever `drawnStart` is.
  - A plan-unit title is taken from the whole history: a `plan` call before `drawnStart` still labels the drawn units.
  - `drawnExchangeCount` is 0 for `[]`, 8 for start 0, and 5 for the start 5 exchanges back.
- `tests/session-find-scope.test.tsx` (render `SessionFind` with new helpers): with `drawnStart > 0` the hint reads `Searching the last 5 exchanges · scroll up to search further`, and with `drawnStart = 0` there is no hint. Re-rendering with a smaller `drawnStart` while a query is applied adds the newly drawn hits without retyping. Changing only the query does not call `findUnits` again (spy on it through a module mock or count units identity).

## Part 2 — Scrolling up draws 5 more exchanges
Form: light

**Goal.** A learner's own upward scroll that brings the "Earlier history" divider into view draws the 5 exchanges before the current start and keeps the reading position. Programmatic scrolls never do.

**Rules.** Tests first and locked. New test files with new helpers. Decisions copied from above: the learner's upward scroll draws 5 more exchanges while the divider is in view; it applies to all reading, not only while Find is open; programmatic scrolls (landing, Find, the turn follow) and a divider visible at open draw nothing by themselves; the divider buttons stay.

**Changes**
- New `components/use-auto-draw-earlier.ts`: `useAutoDrawEarlier({ scrollerRef, dividerRef, enabled, onDraw })`.
  - **Learner upward intent** means: a `wheel` with `deltaY < 0`; a `touchmove` whose finger moves down (the content moves up); a `keydown` of `ArrowUp`, `PageUp`, `Home`, or `Space` with Shift, while the scroller or its descendants have focus or no editable element is focused; or a `scroll` event that lowers `scrollTop` within 1 000 ms after a `pointerdown` on the scroller itself (a scrollbar drag).
  - On such an intent, if `enabled` is true and the divider's box overlaps the scroller's visible box (divider bottom ≥ scroller top and divider top ≤ scroller bottom), it calls `onDraw()` once. It does not call again until the parent signals the draw has been committed: `enabled` goes false, then true again, or the divider element changes.
  - Every listener is removed on unmount.
- `components/chat.tsx`:
  - Give the `EarlierHistoryDivider` a ref (forwarded to its root element).
  - Call `useAutoDrawEarlier` with the conversation scroller (`scrollContextRef.current?.scrollRef`), `enabled = drawnStart > 0 && !drawingEarlier`, and `onDraw = () => applyDrawnStart(showEarlierStart(nativeMessages, drawnStart), true)`. This is the same call as **Show earlier**, so the existing `keepScroll` layout effect keeps the reading position.
- `components/earlier-history-divider.tsx`: accept and forward a ref to the root `div`. No visual change.
- Docs: `docs/architecture.md`, section "Drawn history": after the Show earlier / Show all sentence, add "A learner's own upward scroll that brings the divider into view does the same as Show earlier (`use-auto-draw-earlier.ts`); programmatic scrolls never draw."

**Tests.** `tests/auto-draw-earlier.test.tsx`, a test component using the hook, with a stubbed `getBoundingClientRect` on the scroller and the divider:
- A wheel with `deltaY < 0` while the divider overlaps the scroller → `onDraw` called once. With `deltaY > 0` → not called.
- A wheel up while the divider is above the visible box (no overlap) → not called.
- A `scroll` event that lowers `scrollTop` with no `pointerdown` before it (programmatic) → not called. The same within 1 000 ms after a `pointerdown` on the scroller → called. After 1 000 ms → not called.
- `ArrowUp` / `PageUp` / `Home` keydown with the divider visible → called. `ArrowUp` while a textarea is focused → not called.
- Two wheel-ups in a row before `enabled` toggles → `onDraw` called once. After `enabled` goes false then true, the next wheel-up calls it again.
- `enabled` false → never called. Unmount removes every listener (a wheel after unmount calls nothing).
- In `chat.tsx` context (render test with new helpers): a session with 12 exchanges opens with 5 drawn. A wheel-up with the divider in view draws the 5 before them, and the scroll offset grows by the added height (position kept).

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh` (installs `LearnHarness Local` beside the fork release).

## Status per part

| Part | Status |
|---|---|
| 1 Find covers the drawn history | green (light) after one `--issue` round (test fixture types), build-review/20261206-171128-047-part-1 |
| 2 Scrolling up draws more | green (light), build-review/20261206-171634-047-part-2; the divider gets `key={drawnStart}` so the hook re-arms after each draw (implementer's call) |
| Build and install | installed by `after_plan` 2026-12-06; the build to test comes after plan 048 |
