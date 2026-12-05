# 043 — The plan 029 learner-scroll test scrolls like a wheel

Status: **done** 2026-12-06 (owner chose the fix in session; inline, test-only).

## Context

On the PR #9 branch CI run (47581019944), the test `tests/reading-position-live.test.tsx` "leaves the learner's position alone when they scroll during the turn" failed; it failed about 1 in 4 runs locally too. After `learnerScrollTo(200)` the view ended at 206–249 px, while the test allows 5 px.

## Cause (diagnosed with probes, removed)

`learnerScrollTo` imitated the learner with a bare `scroll` event. `use-stick-to-bottom` 1.1.6 judges a bare scroll in a `setTimeout(…, 1)`. A smooth-follow frame (`requestAnimationFrame`) that is already due writes `scrollTop` once more before that check. So the view moved one spring step after the learner's scroll, and then following stopped. The probe on a failing run showed:

- `handleScroll {scrollTop: 200}`
- the library's own `set 238`
- `escape-check {isAtBottom: true, lastScrollTop: 660}`.

Rejected hypothesis: fake frame ordering only. With 16 ms frames the test failed more often (25/30), not less.

A wheel or trackpad scroll goes through the library's `handleWheel`, which stops following at once. Learners scroll that way, so the app was not wrong. A keyboard or scrollbar scroll can still be nudged by one step; that's library behaviour, left as it is (owner's choice).

## Owner decision (2026-12-06)

The test scrolls like a wheel. The app is unchanged.

## Part 1 — learnerScrollTo sends a wheel event first
Form: inline

- `tests/helpers/reading-position.tsx`:
  - `learnerScrollTo` first dispatches a `wheel` event with `deltaY = next − scrollTop`, then sets `scrollTop` and dispatches `scroll`.
  - The fake `getComputedStyle` reports `overflow: "auto"` for the transcript scroller, so the library's wheel handler finds it.
- Proof: the loop that failed 25/30 with 16 ms frames passes 30/30. With the helper's real 0 ms frames it passes 40/40, and all `tests/reading-position-*.test.tsx` pass 3× in a row.

## Status per part

| Part | Status |
|---|---|
| 1 Wheel-like learner scroll | done (inline) |
