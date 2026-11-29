# 034 — The lesson record counts own-words answers instead of quoting each one

Status: **approved** 2026-11-29.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged. The part carries its own texts and rules. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 033; re-locate by symbol name.

## What this fixes

Plan 033's recap cut ran in the SpeechSignalProcessing lesson on 2026-11-29 18:47 and wrote a 57 KB lesson record, up from 23 KB. Right after it, the app reported that compacting would not free enough room (`compaction-skipped`).

The cause is in `condenseLessonRecordPlan` (`src/core/lesson-record.ts`). It groups each node's answers by their result text with the trailing `(…)` removed. An explain answer's result is `own words, ungraded: "<quote>"`, so every own-words answer becomes its own group. The counts line then lists each one with its quote: node `stoch` has 41 entries. The `## Plan` section is 37 KB; with own-words answers counted it would be about 12 KB.

The newest-gap line also picks an ungraded own-words answer as a "gap".

## Owner decisions (2026-11-29)

1. Own-words answers are counted, as in `41 asked: 2 right, 1 wrong, 38 own words`, never listed with quotes.
2. The newest-gap line shows only graded misses: the newest answer that is wrong or didn't know. Own-words answers appear only in the count.

## Part 1 — Count own-words answers; gaps are graded misses

Form: light

Rules:
- In `condenseLessonRecordPlan` (`src/core/lesson-record.ts`), an answer whose result starts with `own words, ungraded:` has the category `own words`. All such answers of a node add up to one `N own words` entry in the counts line. The other categories keep today's rule: the result text without its trailing ` (…)`.
- The newest-gap line is the newest answer of the node whose category is neither `right` nor `own words`. With none, there is no gap line.
- Records already stored keep working without rewriting the record files. The function runs at replay (`toLlmMessages` in `src/core/native-messages.ts`) and in the agy byte budget (`antigravityKeptTail` in `src/server/compaction.ts`), and there it also normalizes lines that are already condensed:
  - A counts line (`    · N asked: …`) that contains `own words, ungraded: "…"` items is rewritten. Those items are summed into one `N own words` entry, in the position of the first one. The other entries keep their order. `N asked` stays as it is.
  - A `    · newest gap: …` line whose result starts with `own words, ungraded:` is dropped. The graded gap behind it can no longer be recovered from the condensed text.
  - Quotes can contain `, ` and digits. The rewrite must parse the counts line safely, for example by splitting the items on `, <digits> ` boundaries only outside a quoted `own words, ungraded: "…"` item. A malformed line is left unchanged.
- The function stays idempotent: condensing an already-condensed record again changes nothing.
- No other section changes (`## The learner, per node`, the judgment, the header).
- Docs: in `docs/architecture.md`, "Units, the lesson record and unit cuts", step 3 (Record), add one sentence: own-words answers are counted, and the newest gap is the newest graded miss.

Tests: a new `tests/record-own-words.test.ts`, using new helpers only.
- Raw question lines for one node (2 right, 1 wrong, 3 own words) → `6 asked: 2 right, 1 wrong, 3 own words`, and the gap line is the wrong one, even when an own-words answer is newer.
- Only own-words answers → a counts line and no gap line.
- An already-condensed counts line with 3 `own words, ungraded: "…"` items, one quote containing `, 2 right` → `N own words` summed, the other entries unchanged.
- A condensed own-words gap line → dropped.
- Condensing twice equals condensing once.
- A fixture shaped like the real record (a node with 41 answers, 38 of them own words) → the `## Plan` section shrinks at least threefold.

## Verification

- Gates; build + install as `after_plan` (the app must be closed).
- Hand check: SpeechSignalProcessing's next turn replays the record at about 30 KB, and the `compaction-skipped` notice does not come back at the next compaction.

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261129-185303-034-part-1, light, 1 round). Rulings: two plan 022 tests in `tests/lesson-record-condense.test.ts` expected quoted own-words entries and own-words gaps (test wrong, updated to `1 own words` / the graded gap). Checked on the real record: replayed lesson record 56.6 KB → 23.9 KB (`## Plan` 37 → 4.2 KB); idempotent. Open: a condensed line mixing a plain `N own words` with quoted items sums both.
- after_plan: build + install ok 2026-11-29.
