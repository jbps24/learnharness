# Plan 056: The figure invert switch is saved on the job record

## Context

Plan 055 shows a finished figure at its dispatch card as soon as the Figure agent's job is done. The invert switch was still saved on the figure's steer message (`details.ui.inverted`, via `POST /api/chats/[id]/artifact-ui` with `{ messageId, inverted }`). That message does not exist while a question is open, so a toggle made before answering was not saved.

**Owner decisions (2026-12-10):**
- A toggle made before answering must be saved too.
- It is saved **on the job record**: one place for every figure from now on. Older figures read their old steer value until they are toggled again. The steer message is no longer written to for a figure whose job record exists.

Demos are unchanged: they still render in their steer card and save there.

## Part 1: Save and read a figure's invert switch on its job record

Form: full

Why full: a new persisted field on the job record and a new write path in a route.

Result: GREEN 2026-12-10 (full ladder, run build-review/20261210-104728-056-part-1, 32m). Tests in tests/artifact-ui-job.test.ts and tests/figure-invert-job.test.tsx; the plan 055 tests were updated for the dropped `messageId`. Built; install waited because the app was running. Not yet checked in the app.

Rules:
1. **Data.** `JobRecord` ([src/core/contracts/jobs.ts](src/core/contracts/jobs.ts)) gets an optional `ui?: { inverted: boolean }`, documented as the learner's display choice for a figure (visual jobs only). Absent means never toggled. `JobPatch` already admits it (`Partial<Omit<JobRecord, …>>` in [src/core/ports.ts](src/core/ports.ts)).
2. **Write route.** [app/api/chats/[id]/artifact-ui/route.ts](app/api/chats/[id]/artifact-ui/route.ts) accepts a second input shape, `{ input: { jobId: string, inverted: boolean } }`, beside today's `{ messageId, inverted }`:
   - 404 `Unknown chat` for an unknown chat (as today).
   - 400 when the body has neither a string `messageId` nor a string `jobId`, when it has both, or when `inverted` is not a boolean.
   - `jobId` path: 400 unless `stores.jobStore.getJob(jobId)` exists, has `chatId === id`, `kind === "visual"` and `status === "done"`. Otherwise `stores.jobStore.updateJob(jobId, { ui: { inverted }, updatedAt: job.updatedAt })`. Passing the old `updatedAt` keeps the jobs feed order unchanged: a display choice is not job activity. Respond `{ ok: true }`.
   - `messageId` path: unchanged (demo and visual steers).
   - Update the route's header comment.
3. **Read order** for a figure's initial switch state, wherever the figure renders: `job.ui?.inverted` if set, else the steer's `details.ui.inverted` if the steer is in the transcript, else `false`.
4. **Where a toggle saves.** A figure whose job record is in the jobs feed saves with `{ jobId, inverted }`, at the dispatch card and also when the steer card renders it as the fallback (dispatch not drawn). Only a figure with no job record (legacy) saves on the steer with `{ messageId, inverted }`, as today.
5. **Client.**
   - [components/figures-at-dispatch-context.ts](components/figures-at-dispatch-context.ts): `FigureAtDispatch` becomes `{ jobId: string; inverted: boolean }`, with `inverted` per rule 3. `messageId` is dropped. `buildFiguresAtDispatch` keeps its selection rules from plan 055.
   - [components/artifacts/visual-output-card.tsx](components/artifacts/visual-output-card.tsx): `VisualOutputCard` takes an optional `jobId`. On toggle with a chat page: if `jobId` is set, POST `{ input: { jobId, inverted } }`; else, if `messageId` is set, POST `{ input: { messageId, inverted } }` as today; else local only. Same optimistic local state, same silent `.catch`.
   - [components/artifacts/dispatch-card.tsx](components/artifacts/dispatch-card.tsx): passes `jobId={job.id}` and `initialInverted` per rule 3 (from the context entry; with no entry, `job.ui?.inverted ?? false`).
   - [components/artifacts/steer-card.tsx](components/artifacts/steer-card.tsx), visual case, when it renders the figure: looks up the job in `JobsContext` by the steer's `subagentResult.toolCallId`. If found, it passes `jobId` and `initialInverted` per rule 3. If not, it keeps today's `messageId` and steer value.
6. A server write announces `jobs-changed` (the store does that on every write). The refetch does not reset the card's local state, and job status does not change, so no settle or re-sync fires.

Files: the six named above, plus tests.

Tests (new files and helpers only; do not reuse existing fixtures):
- Route, `jobId` path: a done visual job of this chat → 200, job record now has `ui.inverted` matching the body, `updatedAt` unchanged, and the chat's messages are untouched. A job of another chat, a running visual job, a done demo job, an unknown jobId → 400 and nothing written. Both `jobId` and `messageId` → 400. Neither → 400. Non-boolean `inverted` → 400. The `messageId` path keeps its current behavior (existing tests still pass).
- `buildFiguresAtDispatch`: `inverted` comes from `job.ui.inverted` when set, even if the steer says otherwise. It falls back to the steer's value, then to `false`. The entry carries `jobId`.
- `VisualOutputCard`: with `jobId`, a toggle POSTs `{ input: { jobId, inverted: true } }` to `/api/chats/<chatId>/artifact-ui`. With only `messageId`, it POSTs the `messageId` body. With neither, no fetch.
- Dispatch card: a done visual job with `ui: { inverted: true }` renders the figure inverted (the invert filter style on `visual-svg`). A toggle before any steer exists POSTs the `jobId` body.
- Steer card fallback (figure not in the dispatch map) with its job in `JobsContext` → toggle POSTs the `jobId` body. Without a job → the `messageId` body.

Docs: update the header comments of the route, `VisualOutputCard` and the `JobRecord` field. If CONTEXT.md or `docs/` describe where the invert switch is stored, amend them in this part.

## Verification

- Ladder gates: typecheck, lint, full tests, sanitizers, mutants.
- End of plan: build + install "LearnHarness Local" (ladder `after_plan`).
- In the app: the teacher dispatches a figure and asks a question. Invert the figure before answering, reload the session: it is still inverted. Answer: it stays inverted, with no second copy. An older figure keeps its old inverted state until toggled.
