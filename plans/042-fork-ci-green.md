# 042 — Fork CI green (Windows label smoke, palette tokens)

Status: **done** 2026-12-05, both parts inline; gates green (7461 pass, lint 0 errors); installed 23:43.

## Context

The first fork CI run after Actions came back (run 47537101765, fork `main` c0ea5684) failed in two places. Plan 041's fork releases only start after a fully green CI run, so both block every release.

1. **Windows standalone, `scripts/smoke-plan-labels.mjs`:** 2 failed checks, both `JetBrains Mono · 11px` (the default size), with label text wider than its box. The cause is in the smoke script. For the default size it empties the rule that keeps older, offscreen plan rows laid out (`content-visibility: visible`). Those rows keep their stale layout after the font switch, so the probe compares new text with old boxes. Upstream fixed this in `34719061` "test(plan): keep older plan rows laid out for every font step (#985)" on 2026-11-29; the fork lacks it. Upstream's Windows CI passes with it.
2. **`tests/status-tokens.test.ts`:** two fixed palette classes break the theme-token law: `fill-amber-500` in `components/plan-block.tsx` (the overview-miss dot, plan 024) and `text-red-400` in `components/settings/antigravity-status.tsx`. The test passes on macOS only because macOS `git grep -E` ignores `\b`, so locally it matches nothing.

## Owner decisions (2026-12-05)

- Fix the Windows failure by taking upstream's `34719061` (cherry-pick), not by changing the fork's CI matrix.
- Both parts inline (TDD by Claude), no ladder run.

## Part 1 — Take upstream's smoke-script fix
Form: inline

- `git cherry-pick -x 34719061` (only `scripts/smoke-plan-labels.mjs` changes: the rule keeps `[data-older-transcript-row]:has([data-testid="plan-block-full"]) { content-visibility: visible; }` for every font and size; only the font-size override stays conditional).
- Check: `npm run build` then `node scripts/smoke-plan-labels.mjs` passes locally on macOS (the CI Windows job is the real proof).

## Part 2 — Palette classes to theme tokens; the test works on macOS
Form: inline

- `tests/status-tokens.test.ts`: replace `\b` in the pattern with `git grep -w` (`["grep", "--untracked", "-n", "-w", "-E", "(text|bg|border|fill|stroke|ring)-(red|green|amber)-[0-9]{3}", "--", "components", "app"]`), so macOS finds the same lines Linux does. Seen red locally first, listing the two lines.
- `components/plan-block.tsx`: `fill-amber-500` → `fill-warning`.
- `components/settings/antigravity-status.tsx`: `text-red-400` → `text-error`.
- Then the full `npm run typecheck`, `npm run lint`, `npm test`.

## Last stage — build and install

`scripts/install-app.sh`.

## Status per part

| Part | Status |
|---|---|
| 1 Upstream smoke fix | done (inline), cherry-pick ad4f2179; proof is the next fork CI Windows job |
| 2 Palette tokens | done (inline); test seen red on macOS with `-w`, then green |
| Build and install | installed 2026-12-05 23:43 |
