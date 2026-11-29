# 033 — A unit cut also fires when a recap moves to another unit

Status: **approved** 2026-11-29.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged. The part carries its own texts and rules. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 032; re-locate by symbol name.

## What this fixes

The SpeechSignalProcessing lesson compacts every 2–3 answers. That is a symptom: the lesson's model context is never cut by unit any more, so compaction alone carries everything.

How it got there (teach tags in `chat_mvvbllhn_781793fa`):
- The first walk went `u1 → u2 → u3 → u8 → … → u6 → u2 → u8` and ended on Nov 16.
- On Nov 24 the only unit cut so far ran. It recorded `finishedUnitIds = u1…u7` and `currentUnitId = u8`.
- Since Nov 25 the teacher has been recapping and filling gaps: `u3 (Nov 25) → u4 (Nov 27) → u5 (Nov 28) → u6 (Nov 29)`, hundreds of messages per unit.
- `unitCutDue` (`src/core/units.ts`) fires only when `currentUnitIndex` passes `finishedUnitIds.length`. `currentUnitIndex` is the furthest unit any teach tag ever reached (u8 here). Moving back to an earlier unit therefore never cuts, and the u3–u6 stretches stay verbatim until compaction squeezes them.

Owner decisions (2026-11-29):
1. Folding stays unit-wide. While a recap or gap-filler stays inside one unit, its context stays. When the teaching moves to another unit, forward or back, the old unit's stretch folds into the lesson record, like a unit cut.
2. Short hops do not cut. A move counts once **two teach checks in a row** belong to the new unit. A single check elsewhere followed by a return keeps the current context.
3. The agy limit change (resume trigger) is not part of this plan.

Calls made by Claude, accepted with the plan:
- Forward progress into a unit never reached before keeps today's trigger: a cut on the first check, since the order guard already makes that real progress.
- The furthest-reached unit stays the measure for progress: the order guard in `src/agent/tools.ts`, the frozen-unit rewrite guard in `src/agent/tools/plan.ts`, the plan map's greyed units, and break cut prep (`atUnitEnd`).
- A recap cut leaves `finishedUnitIds` as it was.

## Part 1 — The focus unit and the recap cut

Form: full

Rules:
- New term, **focus unit**: the unit the teaching is in now. Add it to `CONTEXT.md` next to **current unit**. It is the unit of the newest run of **two or more consecutive teach tags** (`teachTags`, current pass only, `currentPassMessages`) that all lie in one unit. With no such run, the focus unit is the unit of the first teach tag after the newest lesson record's kept message. With no record and no tag, there is none.
- New pure function in `src/core/units.ts`, `recapCutIndex(tree, messages): number`. It returns the message index of the newest qualifying run's first tag, or −1. A run qualifies when:
  - its first tag lies after the newest lesson record's `firstKeptMessageId` (or anywhere in the pass, with no record);
  - its unit differs from the record's `currentUnitId` (with no record: from the unit of the pass's first run).
- `recapCutDue(tree, messages)` is `recapCutIndex(...) >= 0`, and only when `currentPass(messages) !== "overview"` (as for `unitCutDue`).
- Examples, with tags by unit:
  - Record `currentUnitId u8`, then tags `u3 u3 u4 u4 u5 u6 u6` → index of the first `u6`. One cut folds everything before it; earlier moves are caught up in one cut.
  - Record `u6`, tags `u6 u4 u6 u6` → −1 (single hop).
  - Record `u6`, tags `u6 u4 u4` → index of the first `u4`.
  - Record `u6`, tags `u6 u6` → −1.
- `src/server/unit-cut.ts`:
  - When no pass cut and no forward unit cut is due but `recapCutDue` is, the cut runs with boundary `k = recapCutIndex(...)`.
  - The record's `currentUnitId` is the focus unit's id. `finishedUnitIds` is copied unchanged from the previous record.
  - The judgment, the record facts, the prompt fitting and the failure handling are the same as for a forward cut.
  - The unit number in the "cutting" status (`setRunningUnit` / `compaction-changed`) is the focus unit's number.
- The trigger wiring (`unitCutDueFor` in `src/server/compaction.ts`) also counts `recapCutDue`. The cut runs from the same places as today: the post-turn settle kick and the next turn's gate, unit cut first, then compaction.
- Unchanged:
  - `currentUnitIndex` (furthest reached);
  - `unitCutDue` and the forward cut;
  - the order and rewrite guards;
  - the plan map;
  - `atUnitEnd` / break cut prep;
  - the projection (record, then the verbatim transcript from the kept message);
  - in-unit compaction.
- Docs: in `docs/architecture.md`, "Units, the lesson record and unit cuts", step 2 (Trigger), add the recap cut: focus unit, two checks in a row, one cut that catches up, finished units unchanged.

Tests:
- A new `tests/recap-cut-index.test.ts`, using new helpers only: the four examples above; overview pass → not due; no units → −1; tags whose node is not in the tree are ignored; a pass-start resets the scope.
- A new `tests/recap-cut-run.test.ts`, using new helpers only:
  - A recorded lesson shaped like the real one: a record with `u1…u7` finished and current `u8`, then runs in `u3`, `u4` and `u6`. One cut happens, with `firstKeptMessageId` = the first `u6` tag, `currentUnitId u6` and `finishedUnitIds` unchanged. The projection starts with the new record.
  - A single hop and return → no cut.
  - A forward move into an unreached unit → today's cut, unchanged.

## Verification

- Gates: `npm run typecheck`, `npm run lint`, `npm test`. Build and install as `after_plan`.
- Hand check: open SpeechSignalProcessing and send a message. The gate runs one catch-up cut (status "cutting unit 6"). The record gets a new `lesson-record` marker with `currentUnitId: "u6"`. Compactions then come far apart while the recap stays in u6, and moving on to u7 or back to another unit for two checks folds u6.

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261129-180250-033-part-1, full, 2 rounds). Ruling: the cut-runner test subscribed to events with the wrong `subscribe` signature (test wrong, fixed). Checked on the real lesson record: `recapCutIndex` = the first u6 tag (`dpcm`, msg_mx1yqbc0_9cf00dda), forward cut not due. Open: only the newest run of 2+ tags counts (record u6, tags `u4 u4 u6 u6` → no cut, as the post-turn kick normally cuts the u4 run first); a run starting at the kept message itself does not qualify (no re-fire).
- after_plan: built, not installed (LearnHarness was running).
