# 030 — Opening a lesson starts at the newest answer, with no jump

Status: **approved** 2026-11-29.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Every part carries its own texts and rules (the ladder hands each part only its own section). Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 029; re-locate by symbol name.

## What this fixes

Plan 029 lands an opened lesson on the newest answer's first row, but only after the stats fetch brings the turns (`turnsLoaded` in `components/chat.tsx`). Until then the view sits at the bottom, so it can show the bottom first and then jump. From now on the landing point comes with the page, and the view starts there.

## Owner decision (2026-11-29)

1. The view remembers the landing point so it starts there directly (no bottom-then-jump). Claude's call, accepted with the plan: the landing point is computed on the server from the saved chat record (its `turns`), not kept in browser storage.

## Part 1 — The landing point comes with the page

Form: light

Rules:
- `app/chat/[id]/page.tsx` computes `newestAnswerStartId(chat.messages, chat.turns ?? [])` (`components/transcript-rows.ts`, plan 029 part 1) and passes it to `Chat` as a new prop `initialAnswerStartId?: string`.
- `components/chat.tsx`, on mount: when `initialAnswerStartId` is set, no turn is running at mount (`initiallyInFlight` false), and there is no session-navigation hash target (`messageIdFromHash(window.location.hash)`), the view lands on that row (16 px below the scroller's top, via the existing `landOnAnswerStart`) in a layout effect, so the first paint after hydration already shows it. In that case the transcript `Conversation` gets `initial={false}`, so stick-to-bottom does not scroll to the bottom first; otherwise `initial="instant"` as today.
- The landing on open then counts as done (`openLanded`); the later turns fetch does not land again.
- Fallbacks unchanged: no `initialAnswerStartId`, or its row is not drawn → today's path (bottom, then the plan 029 landing once the turns arrive). A hash target or a running turn at mount → as today.
- The Continue landing, the stop point and the dock rule from plan 029 are unchanged.
- Docs: `docs/architecture.md`, `### Reading position`: one sentence that the opening landing point comes with the page (`initialAnswerStartId`), so the view starts there.

Tests: new `tests/reading-position-first-paint.test.tsx` (with `initialAnswerStartId` set the view lands on that row at mount without any stats fetch answered, and the scroller is never set to the bottom first; a hash target wins; a running turn at mount → no landing; no prop → the plan 029 path still lands after the turns fetch), new `tests/reading-position-page-prop.test.ts` (the page passes `newestAnswerStartId` of the record as `initialAnswerStartId`; a record without `turns` passes `undefined`).

## Verification

- Gates; build + install as `after_plan`.
- Hand check: open a lesson whose last answer is long: it opens on the answer's first line with no visible jump.

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261128-235221-030-part-1, light, 1 round). Ruling: a not-drawn landing row falls back to an instant scroll to the bottom at mount (code fixed); the test's ResizeObserver mock was fixed (test wrong). Open: the hash check reads `window.location.hash` in a lazy state initializer (server render: no hash); it only feeds the `initial` prop, not the markup.
- after_plan: build + install ok 2026-11-29.
