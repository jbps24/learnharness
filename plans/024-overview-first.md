# 024 — Overview first: an overview pass, then a detail pass

Status: **approved** 2026-11-27.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Texts in the Texts section are **confirmed** and used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Symbols were read on `feat/antigravity-cli` @ 5506ee1d; re-locate by symbol name if they moved.

## Context

Today the teacher walks the plan once, node by node, at full depth (a check after every reasoning step). For exam prep this is slow to give the big picture, and by the last unit the first ones have faded. SpeechSignalProcessing shows it: all 28 nodes taught once (db → … → whole), then ad-hoc revisits (taxo, srcfilt, hear, cep, qmf, stoch, fbank).

New teaching style **Overview first**: the whole map once briefly (**overview pass**: gist + one check per node), then once in depth (**detail pass**: today's method, faster where the learner still holds a node). Exam-style problems stay in practice sessions (exam patterns already live there).

## Owner decisions (2026-11-27)

1. Two passes: Overview → Detail. No exam pass; at the end of the detail pass the teacher points to a practice session.
2. Chosen at session start (new-session screen: Full depth / Overview first), and convertible in a running session by a **Start overview pass** button in the plan popup (with a confirm).
3. Converting a taught session starts a new overview pass over all nodes from unit 1, then a detail pass over all nodes.
4. Overview node = gist (core idea, key result in course notation, why it is needed) in one short turn + exactly one check. A miss gets a one-line correction, no repair.
5. Overview → detail: the teacher sums up and calls `start_detail_pass`; a card replaces the composer (like the break card): Start detail pass / Keep going in overview.
6. No unit cuts inside an overview pass (compaction still guards size). Detail pass cuts per unit as today.
7. Every pass start with something taught before it cuts the transcript to the lesson record (convert and detail start). A new session's first overview pass has nothing to cut.
8. Plan statuses reset per pass; the popup shows the pass label; in the detail pass nodes whose overview check missed carry a marker.
9. Names: Overview first, Pass, Overview pass, Detail pass.

## Design (how it fits the existing machinery)

- **Pass = transcript marker, not stored progress** (same rule as node statuses): a new custom marker `pass-start` with `details: { pass: "overview" | "detail" }` and wire content = the pass's session note. Everything position-related reads only the **current pass** = messages after the newest `pass-start` marker (all messages when none → full-depth sessions behave exactly as today).
- `ChatRecord.teachingStyle?: "overview-first"` (absent = full depth). Used only to add the first overview marker at the probe→teacher seam of a new session, and set by convert.
- The pass cut reuses the unit-cut runner (`src/server/unit-cut.ts` `runUnitCut`) with the boundary at the `pass-start` marker, `finishedUnitIds: []`, current unit = unit 1; the judgment merge (`mergeJudgment`) carries per-node learned/errors/open points across passes.
- The detail-pass offer reuses the break-offer shape: server tool with guards (`src/agent/tools/breaks.ts`), silent stay marker via a route (`app/api/chats/[id]/break/route.ts`), turn-composing start via a `ChatInput` (`break-continue` pattern in `src/core/input-events.ts`), dock card (`components/break-dock.tsx`, `openBreakOffer`).

## Texts (**confirmed** 2026-11-27)

- New session, label `Teaching style`; options `Full depth` — `Every node in depth, once.` / `Overview first` — `All nodes briefly first, then again in depth. Good for exam prep.`
- Plan popup button: `Start overview pass`. Confirm: title `Start an overview pass?`, body `The tutor goes through every node briefly, one check each, then offers a detail pass. The conversation so far is replaced by the lesson record.`, buttons `Start` / `Cancel`.
- Plan popup pass label: `Overview pass` / `Detail pass` (nothing without passes). Missed marker tooltip: `Missed in the overview pass`.
- Pass card: heading `Overview done`, line `Every node has had its overview. Next: the detail pass, from unit 1.`, buttons `Start detail pass` / `Keep going in overview`.
- Transcript dividers: `Overview pass` / `Detail pass`.
- Wire notes: `[Session note] The overview pass starts now, at the first node of unit 1.` / `[Session note] The detail pass starts now, at the first node of unit 1.`
- New teacher fragment `src/agent/prompts/teacher/15-passes.md`:
  > ## Passes
  > Some lessons run Overview first: the whole plan once briefly (the overview pass), then once in depth (the detail pass). A [Session note] says when a pass starts; the lesson record names the current pass. Lessons without passes ignore this section.
  >
  > **Overview pass.** Every node in plan order, one short turn each: its core idea, its key result in the course notation, and what it is needed for. Then exactly one check on that gist (`type` "check"). A miss gets a one-line correction and you move on; the detail pass repairs it. No predictions, no step-by-step derivations. When the last node's check is answered, sum up the overview in one line, call `start_detail_pass` and end your turn.
  >
  > **Detail pass.** The full method above, from the first node of unit 1. Measure before teaching: a node the learner still holds gets its check and you move on; slow down where the overview check missed or the record shows open points. When the last node is closed, close the lesson and suggest a practice session for exam-style problems.
  >
  > **Presenting the plan** in an Overview-first lesson: say in one sentence that the lesson runs through the map twice, first briefly, then in depth.
- `start_detail_pass` refusals: not in an overview pass → `This lesson is not in an overview pass.`; nodes left → `The overview has not reached every node yet: {ids}.`; open question → `A question is still open. Offer the detail pass after it is answered.`; offer open → `A detail-pass offer is already open.` Success → `Detail pass offered. End your turn now; the learner chooses in the app.`

## Part 1 — Pass model in core

Form: full

- New `src/core/passes.ts`: `PassKind`, `newPassStartMessage(pass, now)`, `newPassStayMessage(toolCallId, now)` (customType `pass-stayed`), `currentPass(messages): PassKind | null`, `currentPassMessages(messages)` (slice after the newest `pass-start`, or all), `passOfferState(messages)` (newest ok `start_detail_pass` call with no later `pass-start`/`pass-stayed` → `{ toolCallId }`), `overviewMisses(messages): Set<string>` (nodes whose quiz in the newest overview pass was wrong, didn't know or skipped; explain answers never count).
- Pass-scope the position readers: `currentUnitIndex`, `atUnitEnd`, `unitCutDue` (false in an overview pass), `finishedUnitIds` (only a record after the newest `pass-start`) in `src/core/units.ts`; `derivePlanStatusesLh` and the UI fold `derivePlanStatuses` (tags before the newest pass divider part ignored) in `src/core/contracts/plan.ts`.
- `recordFacts` (`src/core/lesson-record.ts`): a `Pass: Overview pass | Detail pass` line when passes exist; check lines from an earlier pass prefixed `overview ·`.
- Register `pass-start` / `pass-stayed` everywhere custom markers are listed (`native-messages.ts` neutral list, `unit-cut.ts` `withoutMarkers`, `input-events.ts` `failedResponseAtEnd` and retry lists — mirror `break-ended` / `break-skipped`); `view.ts` renders `pass-start` as a divider part.
- `ChatRecord.teachingStyle?: "overview-first"` in `src/core/contracts/chat.ts`.
- Tests: new `tests/passes-core.test.ts`, `tests/passes-units-scope.test.ts` (statuses/unit index reset after a marker; no marker = unchanged), `tests/passes-record-facts.test.ts`.

## Part 2 — Pass cut

Form: full

- `src/core/units.ts`: `passCutDue(messages)` — newest `pass-start` exists, no lesson record after it, at least one teach tag before it.
- `src/server/unit-cut.ts`: `runUnitCut` also runs when `passCutDue`: boundary `k` = the marker's index, `finishedUnitIds: []`, `currentUnitId` = first unit id (`""` for a unit-less plan), taught ids = tags in `[s, k)`. Course notes ride after the marker as today.
- `src/server/compaction.ts` `unitCutDueFor`: `unitCutDue || passCutDue`. `src/server/break-cut-prep.ts`: skips in an overview pass.
- Tests: new `tests/pass-cut.test.ts` (cut at marker, record carries merged judgment, no cut on a fresh session's first marker, no unit cut inside an overview pass, unit cuts resume in the detail pass).

## Part 3 — Teacher: tool, fragment, seam

Form: full

- New `src/agent/tools/passes.ts`: `start_detail_pass` (no inputs; guards + texts above), registered in the teacher registry next to `suggest_break` (`src/agent/teacher-agent.ts`).
- `teachTagProblem` (`src/agent/tools.ts`) and the plan rewrite guard (`src/agent/tools/plan.ts` `rewriteGuardProblem`) read `currentPassMessages`.
- New fragment `src/agent/prompts/teacher/15-passes.md` (text above).
- `src/server/chat-handler.ts` (beside the units-note seam): `teachingStyle === "overview-first"`, probe done, no `pass-start` yet → append the overview `pass-start` marker in the write-ahead.
- Tests: new `tests/start-detail-pass-tool.test.ts`, `tests/passes-seam.test.ts`, `tests/passes-prompt.test.ts` (fragment composes into the teacher, not practice).

## Part 4 — Inputs, route, session creation

Form: full

- `ChatInput` `{ type: "pass-start"; pass: "overview" } | { type: "pass-start"; pass: "detail"; toolCallId }` in `src/core/input-events.ts`: appends the marker; the detail variant requires an open offer with that id; overview requires the teaching phase, kind teach, no open question/offer.
- New `app/api/chats/[id]/pass/route.ts` (pattern of the break route): `start-overview` (sets `teachingStyle`, runs `handleChatInput`, drains the stream), `start-detail` `{ toolCallId }` (same), `stay` `{ toolCallId }` (silent `pass-stayed` append). 404 / 409 while a turn runs / 400 on bad state.
- `app/api/chats/route.ts` POST accepts `teachingStyle: "overview-first"` for teach sessions; `src/store/chats.ts` `createChat` stores it.
- Tests: new `tests/pass-input.test.ts`, `tests/pass-route.test.ts`, `tests/chat-create-teaching-style.test.ts`.

## Part 5 — UI and docs

Form: light

- `components/new-session.tsx`: Teaching style choice (teach mode only), sent with the create.
- `components/plan-block.tsx` `PlanPopup` header: pass label; `Start overview pass` button + confirm (disabled while busy, a question or offer is open, or before teaching); missed marker on nodes from `overviewMisses` during a detail pass (`PlanDiagram` prop).
- New `components/pass-dock.tsx` (pattern of `BreakDock`) wired in `components/chat.tsx` `DockOverlay` like `breakOffer` (question/practice keep priority; never folds).
- `CONTEXT.md`: Overview first, Pass, Overview pass, Detail pass, Pass offer. `docs/architecture.md`: one paragraph under teaching.
- Tests: new `tests/render-pass-dock.test.tsx`, `tests/plan-popup-pass.test.tsx`, `tests/new-session-teaching-style.test.tsx`.

## Verification

- Each part: tests first and locked; gates `npm run typecheck`, `npm run lint`, `npm test`.
- After the last part: build + install (ladder `after_plan`).
- Hand check: (a) new Overview-first session on a small topic: plan prose names both passes; overview gives gist + one check per node, no unit cuts; card appears after the last node; Start detail pass cuts and restarts the map at unit 1 with missed markers. (b) Back up `chat_mvvbllhn_781793fa.json`, then in SpeechSignalProcessing press Start overview pass: lesson record appears, map resets, teacher starts at `db`.
