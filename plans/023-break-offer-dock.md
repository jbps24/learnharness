# 023 — Break offer replaces the composer

Status: **approved** 2026-11-26.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow after asking (not a ladder part).
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those the part names as updated. Texts marked **confirmed** are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Line numbers were read on `feat/antigravity-cli` @ 88e6740e; re-locate by symbol name if they moved.

## What this fixes

A break offer (plan 002) shows only as a small chip on a dashed divider in the transcript (`components/break-divider.tsx`): "Short break?" with tiny Take/Skip buttons. It scrolls away with the transcript and is easy to overlook. From now on, while an offer is open and no turn runs, the floating dock shows a **break card instead of the composer**: the learner sees clearly that a break would be good now and chooses Take or Keep going. The transcript divider stays as the record.

## Owner decisions (2026-11-26)

1. **Look:** a card inside the dock shell (the same shell the question docks use) with a small static ring on the left showing the break length as `{len}:00` (echoes the full-screen countdown ring of `components/break-screen.tsx`), and on the right a heading, the learning-time line and two buttons.
2. **Keep going = today's Skip:** it calls the same `answerBreak("skip", toolCallId)`; the composer comes back; the divider settles to "Break skipped". Take calls `answerBreak("take", toolCallId)` and opens the BreakScreen as today. No behaviour on the server changes.
3. **Divider:** while offered it shows its label `Short break?` only: no buttons, no error line. The settled labels (`Break skipped`, `On break`, `Break · m:ss`) are unchanged.
4. **Timing:** the card replaces the composer only once the turn has ended (not `busy`); while a turn runs the composer stays (steering keeps working). The card's buttons are disabled only while the break request is posting (`breakPosting`).
5. **Never fold:** the card does not join dock ownership (`ownsDock`), so the fold machine never collapses it into the slim bar.
6. **Away:** an offer the clock already counts as away (`dividerState(state, breakAway) === "skipped"`) shows no card.
7. A pending question, plugin question or practice problem keeps priority over the card in the dock (the teacher does not pose one together with an offer).

## Texts (**confirmed** 2026-11-26)

- Heading: `Time for a short break`
- Line: `You've been learning for {n} min.` where `{n}` is the learning-minutes value chat.tsx already computes for the StatsBar (`learningMinutesNow`). When that value is `undefined`, the line is not rendered.
- Primary button: `Take a {len} min break`, `{len}` = the offer's `lengthMinutes`, falling back to the settings' break length (`breakLengthMinutes`).
- Secondary button: `Keep going`; when the offer has `oneMoreQuestion: true`: `Answer it first`.
- Ring label: `{len}:00` (e.g. `10:00`).
- Error line: the same `breakError` text as today, now under the card's buttons.

## Part 1 — Break card in the dock

Form: light

**Files.**
- New `components/break-dock.tsx`: `export function BreakDock({ lengthMinutes, learningMinutes, oneMoreQuestion, busy, error, onTake, onSkip }: { lengthMinutes: number; learningMinutes?: number; oneMoreQuestion?: boolean; busy: boolean; error?: string; onTake: () => void; onSkip: () => void })`. Root `data-testid="break-dock"`, padding like the other dock variants (`px-4 py-3`). Static SVG ring (full circle, the `break-screen.tsx` geometry scaled down, `stroke-primary`), ring label in `tabular-nums`. Primary `Button` for Take, `Button variant="ghost"` for Keep going / Answer it first; both `disabled={busy}`. Error line `data-testid="break-dock-error"` with `text-destructive`, only when `error` is set.
- `src/core/breaks.ts`: new pure `export function openBreakOffer<T extends { state: "offered" | "taken" | "skipped" | "ended" }>(newest: T | undefined, away: boolean, busy: boolean): T | undefined` — returns `newest` when `dividerState(newest.state, away) === "offered"` and `!busy`, else `undefined`. Re-export it wherever `dividerState` is exported from `@/src/core`.
- `components/break-divider.tsx`: remove the Take/Skip buttons and the error line; props become `{ data: BreakDividerData }` (drop `busy`, `error`, `onTake`, `onSkip`). `BreakDividerData` unchanged.
- `components/chat.tsx`:
  - next to `newestBreak` (~l.1271): `const breakOffer = openBreakOffer(newestBreak, breakAway, busy);`
  - transcript (~l.1996): `<BreakDivider data={{ ...data, state: dividerState(data.state, breakAway), lengthMinutes: data.lengthMinutes ?? breakLengthMinutes }} />` without action props.
  - pass a new optional `DockOverlay` prop `breakOffer?: React.ReactNode` (~l.2348, beside `composer`): the rendered `<BreakDock … />` when `breakOffer` is set (with `learningMinutes={learningMinutesNow}`, `busy={breakPosting}`, `error={breakError}`, the `answerBreak` handlers), else `undefined`.
  - in `DockOverlay` (~l.2626): the `mode` key (~l.2825) gets `breakOffer ? "break"` after the question/practice branches and before `"chat"`, so the existing shell morph runs on the swap; the content chain (~l.3191) renders `breakOffer` in place of `composer` when no question/plugin/practice variant applies. `ownsDock` (~l.2755) is unchanged.
- `CONTEXT.md`, "One-more-question offer": `Skip then reads "Answer it first"` → `Keep going then reads "Answer it first"`; add one sentence to "Break suggestion" that the offer shows as a break card in place of the composer once the teacher's turn ends.

**Tests.**
- New `tests/render-break-dock.test.tsx`: renders heading, `You've been learning for 46 min.` (learningMinutes 46), `Take a 10 min break`, `Keep going`, ring label `10:00`; `learningMinutes` undefined → no "You've been learning" text; `oneMoreQuestion` → `Answer it first` and no `Keep going`; `lengthMinutes` 15 → `Take a 15 min break` and `15:00`; clicks call `onTake` / `onSkip` once each; `busy` → both buttons disabled; `error="x"` → `break-dock-error` with `x`, none without error.
- New `tests/break-offer-open.test.ts`: `openBreakOffer` returns the offer for `offered`, not away, not busy; `undefined` when busy, when away, for `taken`/`skipped`/`ended`, and for `undefined`.
- New `tests/dock-break-offer.test.tsx`: mounting `DockOverlay` (follow the setup used in `tests/dock-height.test.tsx`, with new helpers in the new file) with `breakOffer` set and no question/practice renders `break-dock` and not the composer element; without `breakOffer` it renders the composer; with a pending question and `breakOffer` the question dock wins.
- Updated (named here): `tests/render-break-divider.test.tsx`, `tests/render-break-divider-error.test.tsx`, and the `BreakDivider` block of `tests/breaks-ui-mutants.test.tsx` — the offered divider renders `Short break?` and no buttons and no error line; their button/error assertions move into `tests/render-break-dock.test.tsx`.

## Last stage — build and install (after the part, not a ladder part)

`desktop:dist`, replace `/Applications/LearnHarness.app`, after asking. Hand check: in a teaching lesson ask for a break; when the turn ends the card replaces the composer; Keep going brings the composer back and the divider reads "Break skipped"; Take opens the countdown; a reload mid-offer still shows the card.

## Status per part

- Part 1: **green** 2026-11-26 (build-review/20261126-100800-023-part-1, light, 1 round; one ruling: the old divider-button assertions in `tests/breaks-ui-mutants.test.tsx` were test-wrong and moved to the dock). One `--issue` round (build-review/20261126-102816-023-part-1): the heading had a stray "?", now the confirmed text, with a test. The shell morph on the swap is not checked in a browser yet.
- Installed 2026-11-26 11:51 (desktop:dist of 7667ef20).
