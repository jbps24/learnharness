# 039 — A resizable pinned side question

Status: **done** 2026-12-02. Part 1 green (light), build-review/20261202-133117-039-part-1; built, install waits for the app to quit.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## What this builds

A side question pinned to the side (`SideThreadPanel`, `components/side-thread.tsx`) is a fixed `w-[22rem]` (352 px) column at the right edge of the session row. On the owner's widescreen monitor that means looking far to the right all the time; dragging its left edge wider brings its text closer to the middle.

## Owner decisions (2026-12-02)

1. The width is stored in **pixels** (not a share of the window like the left sidebar, plan 016), remembered across restarts, for all sessions.
2. The default stays **352 px**.
3. Out of scope: a per-session width; the floating (unpinned) popover and the left sidebar do not change.

## Spec-level choices (approved with this plan)

- **Width** = `clamp(stored, 280, max(280, row − 640))` px, where `row` is the width of the panel's parent row (the conversation plus the panel; the left sidebar is outside it, so its width is counted automatically). 640 px is the lesson's floor (`LESSON_MIN_WIDTH`, `components/sidebar-width.ts`); when the row is too small even for 280 px, the 280 px minimum wins. A clamp is display-only: the stored width comes back when the row grows again.
- **Stored** in `localStorage` key `lh:side-panel-width`, read and written in try/catch; missing, non-numeric, non-finite or below-280 values mean 352.
- **Handle:** a 6 px hit area over the panel's left border, `cursor: col-resize`, a faint highlight on hover, on focus and while dragging (same classes as the left sidebar's handle). Pointer drag with pointer capture; dragging left widens; the width updates live and is saved on release. A focusable `role="separator"`, `aria-orientation="vertical"`, `aria-valuenow` = the shown width, `aria-valuemin` 280, `aria-valuemax` = the current maximum, `aria-label` **confirmed** `Resize side question`. ← widens and → narrows by 16 px (saved); Home and double-click reset to 352 (the stored key is removed).

## Part 1 — Width model and handle on the pinned panel
Form: light

**Goal.** The pinned side question can be resized by dragging its left edge; the width is remembered across restarts and stays within the limits above.

**Rules.** Tests first and locked. New test files only; existing tests keep passing unchanged. Texts marked **confirmed** are used verbatim. `components/chat.tsx` does not change.

**Values (copied from the spec above).** Default 352 px, minimum 280 px, lesson floor 640 px (import `LESSON_MIN_WIDTH` from `components/sidebar-width.ts`, do not redefine it), key step 16 px, storage key `lh:side-panel-width`, `aria-label` **confirmed** `Resize side question`.

**Changes**
- New pure `components/side-panel-width.ts`:
  - `export const SIDE_PANEL_DEFAULT_WIDTH = 352;` `export const SIDE_PANEL_MIN_WIDTH = 280;`
  - `export function sidePanelMaxWidth(rowWidth: number): number` → `Math.max(SIDE_PANEL_MIN_WIDTH, rowWidth − LESSON_MIN_WIDTH)`; a row of 0 or less (not measured yet) → `Infinity`.
  - `export function sidePanelWidth(wanted: number, rowWidth: number): number` → `Math.round(wanted)` clamped to `[SIDE_PANEL_MIN_WIDTH, sidePanelMaxWidth(rowWidth)]`.
  - `export function parseSidePanelWidth(raw: string | null): number` → the rounded number when finite and ≥ 280, else 352.
- `components/side-thread.tsx` `SideThreadPanel`: replace `w-[22rem]` with an inline `style={{ width }}` from the model and add `relative`. The panel keeps the stored width in state (read once on mount from storage) and the row width (a `ResizeObserver` on the `<aside>`'s `parentElement`, reading its `clientWidth`; disconnected on unmount). The handle is the first child of the `<aside>`, `absolute inset-y-0 left-0 z-10 w-1.5`, with the left sidebar's handle classes (`components/sidebar.tsx`, `role="separator"` block). Drag: pointerdown records the start x and shown width, window `pointermove` sets a live width `sidePanelWidth(startWidth + startX − x, row)`, `pointerup`/`pointercancel` saves it and removes the listeners; an unmount mid-drag removes them too. Keys as in the spec; Home and double-click remove the storage key and return to 352.
- `docs/architecture.md` line 74 (the side-question paragraph): replace "the dock keeps its existing width." with "the dock is 352px wide by default; dragging its left edge (or ←/→ on the focused handle) resizes it between 280px and the width that leaves the lesson 640px, remembered across restarts in `lh:side-panel-width`; double-click or Home resets it." Nothing else in the paragraph changes.

**Tests.**
- `tests/side-panel-width.test.ts` (pure):
  - `sidePanelWidth(352, 1600) === 352`; `sidePanelWidth(200, 1600) === 280`; `sidePanelWidth(900, 1200) === 560`; `sidePanelWidth(400, 800) === 280` (minimum beats the lesson floor); `sidePanelWidth(500, 0) === 500` (row not measured); `sidePanelWidth(352.6, 1600) === 353`.
  - `parseSidePanelWidth` → 352 for `null`, `""`, `"abc"`, `"200"`, `"Infinity"`; 600 for `"600"`; 600 for `"600.4"`.
- `tests/side-panel-resize-handle.test.tsx` (render `SideThreadPanel` with a child into a parent row whose `clientWidth` the test controls, with a stub `ResizeObserver` the test can fire and a Map-backed `localStorage`, like `tests/sidebar-resize-handle.test.tsx`):
  - no stored value, row 1600 → the `<aside>` width is `352px`; the separator has `aria-label` `Resize side question`, `aria-orientation` `vertical`, `aria-valuenow` 352, `aria-valuemin` 280, `aria-valuemax` 960.
  - stored `"500"` → `500px`.
  - drag: pointerdown at x 1000, pointermove to 900 → `452px` while dragging and nothing stored yet; pointerup → stored `"452"`.
  - drag past the maximum: row 1200, pointerdown at 1000, move to 0 → `560px`; pointerup stores `"560"`.
  - row shrink is display-only: stored `"500"`, row fires 1000 → `360px` and storage still `"500"`; row fires 1600 → `500px`.
  - keys: ArrowLeft from 352 → 368 stored `"368"`; ArrowRight → 352; Home → 352 and the key removed; double-click after a drag → 352 and the key removed.
  - storage whose `getItem`/`setItem`/`removeItem` throw → renders 352px, and a drag plus pointerup does not throw.
  - unmount mid-drag → a later window `pointermove`/`pointerup` neither throws nor writes storage.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`; ask before quitting a running LearnHarness.

## Status per part

| Part | Status |
|---|---|
| 1 Width model and handle | green (light), build-review/20261202-133117-039-part-1; ← widens / → narrows per the spec; `aria-valuemax` omitted until the row is measured (implementer's call) |
| Build and install | built 2026-12-02; not installed (LearnHarness was running) |
