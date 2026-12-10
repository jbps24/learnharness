# Plan 055: Figures show as soon as the Figure agent finishes

## Context

In exam practice (Regelungssysteme), the teacher announces the next exam problem ("Als Nächstes folgt Aufgabe 6 … ich lasse gerade das Ortskurven-Diagramm laden") and dispatches the Figure agent. In the same turn it asks a question (the Aufgabe 5 reality check). The figure job finishes while that question is open. The figure still appears only after the learner's next answer, so Aufgabe 6 cannot be worked on.

Cause: a finished figure is shown only by its steer card (`SubagentSteerCard` → `VisualOutputCard`), and the steer message joins the transcript only through the wake pipeline. The pipeline deliberately holds steers while a question is unanswered (`waitForIdle` / `hasUnresolvedQuestion` in [src/server/jobs.ts](src/server/jobs.ts)). A question stopper ends the run before the post-turn poll, so the answer run picks the steer up at its start. This server behavior is correct and stays as it is. The model may not see the result before the answer, because a dangling question breaks provider conversion.

But the client already has the figure: the runner writes `result` and `status: "done"` in one update ([src/agent/subagents/runner.ts:316](src/agent/subagents/runner.ts#L316)), the store announces jobs-changed, and `/api/jobs` returns full `JobRecord`s (with `result`) into `JobsContext`. Today `DispatchCard` shows only the "Figure agent finished" line for a done job.

**Owner decision (2026-12-10): "stays put".** The figure renders under the teacher message that dispatched it, where the "Figure agent finished" line sits now, as soon as the job is done. The later steer card shows no second copy, so nothing jumps. Old sessions also show their figures at the dispatch spot.

UI only. No server, wake-pipeline or model-facing text changes.

## Part 1: The figure renders at its dispatch card

Form: light

Why light: small UI change, no persisted data, nothing model-facing.

Result: GREEN 2026-12-10 (light ladder, run build-review/20261210-100900-055-part-1, 21m). Figure card moved to components/artifacts/visual-output-card.tsx (no import cycle); map + context in components/figures-at-dispatch-context.ts; tests in tests/figures-at-dispatch.test.tsx. Built and installed (after_plan). Not yet checked in the app.

Behavior:
1. **Dispatch card.** For `kind === "visual"`, when the matching job (by `toolCallId`, from `JobsContext`) has `status === "done"` and `result.svg` is a non-empty string, `DispatchCard` renders `VisualOutputCard` with `output={job.result}` in place of the "Figure agent finished" one-liner. In every other case it behaves as today: running (activity card), error ("failed" line), refused, done without a usable svg ("finished" line). Other job kinds are unchanged.
2. **Steer card, no second copy.** For a `visual` steer, `SubagentSteerCard` renders nothing when its figure is already shown at the dispatch card. This applies only when the steer's result succeeded (non-empty svg). Failure steers keep today's failure card. Otherwise, for example when the job record is missing (legacy) or the dispatch message is not drawn (drawn history cut between the dispatch and the steer), the steer card renders the figure as today, so a figure is never lost.
   - Mechanism: `chat.tsx` already holds `messages`, `isDrawn` and `jobs`. It computes a `Set<string>` of toolCallIds whose figure the dispatch card shows: drawn `tool-visual` parts whose job is done with a non-empty svg. It provides the set through a new small context (e.g. `FiguresAtDispatchContext` beside `components/jobs-context.ts`). `SubagentSteerCard` reads the toolCallId from `message.metadata.subagentResult.toolCallId` (as the plugin branch does) and returns `null` when it is in the set.
3. **Brightness inversion.** The persisted state lives on the steer record (`details.ui.inverted`, written by `/api/chats/[id]/artifact-ui` with the steer `messageId`). The steer id is deterministic: `steer_${job.id}`.
   - Once the steer is in the transcript, the dispatch-side figure passes `messageId = steer_${job.id}` and seeds `initialInverted` from that steer's `details.ui.inverted`. Toggling then saves, as today.
   - Before the steer has landed (the open-question window), the toggle works but stays local and is not saved. It is not written later either. (Keeps the change UI-only; say so if this should change.)
   - The context from step 2 can carry `{ messageId, inverted }` per toolCallId for this. One map serves both cards.
4. Download, fullscreen and learner-image/PDF-crop snapshots (`result.image.snapshotId`) work unchanged: it is the same `VisualOutputCard`.

Files:
- [components/artifacts/dispatch-card.tsx](components/artifacts/dispatch-card.tsx): visual + done + svg → `VisualOutputCard`. Update the header doc comment ("the artifact itself arrives in the steer message right below" is no longer true for figures).
- [components/artifacts/visual-card.tsx](components/artifacts/visual-card.tsx): update the doc comment. `VisualCard` keeps delegating to `DispatchCard`.
- [components/artifacts/steer-card.tsx](components/artifacts/steer-card.tsx): the `visual` case returns `null` when the toolCallId is in the dispatch-shown set and the result succeeded. Update the doc comment.
- [components/chat.tsx](components/chat.tsx): compute the toolCallId → `{ messageId?, inverted }` map from `messages` + `jobs` + `isDrawn`, and provide it around the transcript (next to `JobsContext.Provider`, ~line 2026).
- New context module, e.g. `components/figures-at-dispatch-context.ts` (mirror `components/jobs-context.ts`).
- Imports: `dispatch-card.tsx` would import `visual-card.tsx`, which already imports `dispatch-card.tsx`. Check for a cycle and, if needed, move `DispatchCard`'s use into `VisualCard` (VisualCard decides: done + svg → `VisualOutputCard`, else `DispatchCard`). Keep whichever is acyclic, with the same behavior.

Tests (node:test + linkedom, pattern of [tests/dispatch-card-elapsed.test.tsx](tests/dispatch-card-elapsed.test.tsx)):
- Done visual job with svg → `data-testid="visual-card"` renders at the dispatch card; no `dispatch-settled` line.
- Done visual job with empty svg, error job, running job, unknown job → today's output (finished / failed / activity / dispatched).
- Non-visual kinds (research, pdf, demo) done → still the "finished" line.
- Steer card, visual, toolCallId in the set → renders nothing. Not in the set → renders the figure. Failure steer in the set → still the failure card.
- Inversion: with a steer messageId in the map, toggling POSTs to artifact-ui with `messageId: steer_<jobId>`. Without one, there is no fetch.
- The map builder (pure function, exported for tests): includes only drawn visual parts with a done job and non-empty svg, and picks up the steer id and `ui.inverted` when the steer is present.

Docs: update the doc comments named above. Check `docs/` and CONTEXT.md for text that says figures arrive in the steer card ("ASYNC PROTOCOL §4") and amend it in this part.

## Verification

- Ladder gates: typecheck, lint, full tests.
- End of plan: build + install "LearnHarness Local" (ladder `after_plan`).
- In the app: an exam session where the teacher dispatches a figure and asks a question in the same turn. The figure appears under the announcing message when the job finishes, while the question dock is still open. After answering, no second figure appears below the answer and nothing jumps. Reopening an older session shows its figures at the dispatch spot, once each.
