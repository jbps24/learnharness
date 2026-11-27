# 026 — Hide the learning time

Status: **approved** 2026-11-27.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those the part names as updated. Texts marked **confirmed** are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 025; re-locate by symbol name.

## What this adds

The learning time (`23 min`) in the stats row left of the dictate button (`components/stats-bar.tsx`, `data-testid="learning-minutes"`) becomes a toggle: the learner can hide it and show it again with a click.

## Owner decisions (2026-11-27)

1. Shown: the text `{n} min`; on hover (and keyboard focus) the same spot reads `Hide`. Click hides it.
2. Hidden: a small clock icon in its place; on hover (and focus) it reads `Show`. Click shows the time again.
3. The choice is app-wide on this device and kept across restarts (browser storage, like the sidebar's open folders in `components/sidebar-folders.tsx`).

## Texts (**confirmed** 2026-11-27)

- Hover/focus label shown → `Hide`; hidden → `Show`.
- `aria-label`: shown → `Learning time {n} min, click to hide`; hidden → `Learning time hidden, click to show`.

## Part 1 — Learning-time toggle

Form: light

- Rules (owner decisions 2026-11-27): shown → `{n} min`, hover/focus shows `Hide`, click hides; hidden → a clock icon, hover/focus shows `Show`, click shows; the choice is app-wide on this device and kept across restarts.
- Texts (**confirmed** 2026-11-27, verbatim): hover/focus label `Hide` / `Show`; `aria-label` shown `Learning time {n} min, click to hide`, hidden `Learning time hidden, click to show`.
- `components/stats-bar.tsx`: the `learning-minutes` span becomes a `button type="button"` (same `data-testid`, same classes plus `hover:text-foreground`) rendered only when `learningMinutes !== undefined`, as today. Shown: `{n} min`, label `Hide` while hovered or focused. Hidden: `ClockIcon` from `lucide-react` at `size-3.5`, label `Show` while hovered or focused. Fixed min width so the dictate button does not jump between `23 min` and `Hide`.
- New `components/learning-time-visibility.ts`: `LEARNING_TIME_HIDDEN_KEY = "lh.learning-time-hidden"`, `readLearningTimeHidden(): boolean` (false when absent, unreadable or not `"1"`), `writeLearningTimeHidden(hidden: boolean): void` (`"1"` / remove; storage errors swallowed), both wrapped in try/catch like `sidebar-folders.tsx`; the bar reads it on mount (after hydration, so server and first client render show the time).
- Tests: new `tests/learning-time-toggle.test.tsx` (shown text; hover → `Hide`; click → clock icon, no minutes, storage `"1"`; hover → `Show`; click → minutes back, key removed; stored `"1"` at mount → hidden; no `learningMinutes` → no button; aria-labels; storage throwing → still toggles in memory).

## Verification

- Gates; build + install as `after_plan`.
- Hand check: in a lesson hover the time → `Hide`; click → clock; hover → `Show`; restart the app → still hidden.

## Status per part

- Part 1: **green** 2026-11-27 after three `--issue` rounds (build-review/20261127-164517, -165412, -165811 not green; build-review/20261127-170618-026-part-1 green): tests wrap StatsBar in InteractionLayersProvider; the Hide/Show label follows mouse hover and keyboard focus only, never a focus left by a click (owner decision 2026-11-27). Min width `min-w-12` unchecked by eye.
- Run without after_plan on the owner's word (one build after plan 027).
