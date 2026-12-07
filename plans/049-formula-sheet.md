# 049 — Formula sheet: exam recipes collected into a Markdown file

Status: **parts approved** 2026-12-07 (parts 1–3 full, part 4 light); **done** 2026-12-07, all four parts green; build and install held until 051 is done.

## Starting a session on this plan

1. Until the status says **parts approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Why

The owner is studying for the Regelungssysteme exam, which is mostly calculation. Passing it means remembering formulas and fixed solution recipes ("Kochrezepte"). These are now spread over a chat of about 1,170 messages. The app should gather them while the owner works through old exams, in a `.md` file that opens outside the app.

## Goals

- A per-chat on/off option in the chat's right-click menu, with a new or an existing `.md` file as the target.
- The file fills by itself while the owner answers exam tasks, sorted by the lesson plan's units and topics.
- Each recipe follows the route of the owner's Mitschriften and script.

## Non-goals

- No analysis of the whole chat, and no collecting ahead of the exam tasks.
- No derivations, background or intermediate steps.
- No practice sessions, no browser version, no view or editor for the file inside the app.

## What would make it a failure

- A wrong formula, or a route the lecture does not use.
- The owner's own text in the file lost or changed.
- The solution of an exam task readable in the file before the owner has answered it.
- Slower or different lessons.

## Owner decisions (2026-12-07)

1. An entry holds the formulas, the general recipe and **one short solved example**, from an old exam where possible.
2. A **background collector** does the work, not the teacher and not a button.
3. Only what exams actually need is collected. Working on an exam task triggers it, after the fact.
4. The solution path comes from the Mitschriften and the script.
5. **The owner's changes win:** an edited entry is never touched again, a deleted one does not come back.
6. When the option is turned on, the exam tasks **already answered** in the chat are collected once. The rest of the chat is not analysed.

## Approaches

| Approach | Trade-off | |
|---|---|---|
| Background collector | One extra model call per answered exam question; file slightly behind; lessons untouched; also covers tasks already answered | **chosen** |
| Teacher saves entries with a tool | Few extra calls, but more teacher instructions, can forget, no longer sees earlier units | rejected |
| Update on click | Cheapest, but not automatic | rejected |

## Design

Everything below is Claude's proposal unless it repeats a decision above.

### Turning it on and off

- Menu item `Collect formulas` after `Archive`, lesson chats in the desktop app only.
- Off → click shows `New file…` and `Existing file…`, each opening the system file dialog (`.md` only). Cancelling leaves the option off.
- On → a check mark, with the file name below it. Click turns it off; the file stays as it is.
- Turning it on again offers the previous file first, and continues where it stopped.
- File moved or deleted: the menu shows `File not found`, and a click lets the owner pick again. The app never recreates a file silently.
- Last run failed: the menu shows `Last update failed`.

### What triggers a run

- A question counts when the owner has answered it, the teacher has replied, and the question or the teacher text above it names one of the chat's ticked exam files or a dated exam from them. This check is plain code, no model.
- Checked against the real chat: 58 of 198 `explain` questions match.
- A task the teacher invents "in the style of" an exam counts through the same check.
- Known limit: an exam task that names neither file nor date is missed.
- Each handled question is remembered. A failed or interrupted run is picked up after the next answer.
- Turning the option on runs the same check over the existing chat and works through the matches in batches.

### What the collector gets and returns

- Gets: the question, the model answer, the owner's answer, the teacher's reply, the stored course routes (`courseMaterial.methods`) and exam patterns of the likely topics, and the entries already in the file.
- Returns, through a checked submit call: new entries, an exam reference for an existing entry, or nothing. "Nothing" is the right answer when the question was not an exam task.
- Route: the stored course route with file and page. Where two course files differ, the route the owner chose in the lesson, otherwise the one the teacher used. With no stored route, the teacher's, marked as not from the course material.
- A task type that already has an entry gets no second recipe, only the exam reference.
- Model: the **strong** slot, because a wrong formula costs more than the call. It writes in the language of the lesson.

### The file

- The app writes the file, never the model.
- The app keeps to its own block, between two hidden comments. Text outside it is never changed. In an existing file the block goes at the end.
- Order: unit, then topic, in lesson-plan order. Only topics with entries appear. The app only inserts new entries and updates its own unedited ones; everything else in the file stays as it is. So if the lesson plan changes later, sections already written stay where they are.
- Each entry sits between two hidden comments, the first holding its id. The app remembers a fingerprint of what it last wrote:
  - text differs → edited by the owner, left alone from then on;
  - comments gone → deleted by the owner, not written again.
- If the hidden comments are damaged, the app writes nothing and the menu shows `Last update failed`.
- Picking a file that does not hold this chat's block (a new file, or one whose block was deleted) writes all collected entries into it. Picking the moved file continues with the owner's edits and deletions.
- The file is read again right before each write, and replaced in one step.
- Formulas use `$…$` and `$$…$$`, so Obsidian and VS Code show them properly.

```markdown
## Unit 4 · Zustandsraum
### Zustandsregler: Eigenwertvorgabe, Ackermann

#### Zustandsregler durch Koeffizientenvergleich
**Formeln:** $u = -k^T x + V r$, $A_{cl} = A - b k^T$

**Rezept**
1. $A - b k^T$ aufstellen
2. $\det(sE - A + b k^T)$ ausrechnen
3. Wunschpolynom aus den gewünschten Eigenwerten bilden
4. Koeffizienten vergleichen, nach $k^T$ auflösen

**Beispiel** (06.02.2026, A4b): $\lambda_{1,2} = -2 \pm j \Rightarrow s^2 + 4s + 5 \Rightarrow k^T = [7 \;\; -1]$

**Quelle:** Datei und Seite · **Kommt vor in:** 06.02.2026 A4b
```

## Part 1 — The file: insert and update entries without touching anything else
Form: full

**Goal.** A pure function takes the Markdown file's text plus the collected entries and returns the new text. Every byte that is not an unedited entry of this chat stays as it was.

**Files.** New `src/core/contracts/formula-sheet.ts` (types), new `src/core/formula-file.ts` (functions); both exported through `src/core/index.ts`. No file access here.

**Types**
```ts
export interface FormulaEntry {
	id: string;            // "f1", "f2", … unique within the chat, never reused
	nodeId: string;        // plan node
	title: string;
	formulas: string[];    // Markdown, math in $…$
	steps: string[];
	example: { source: string; text: string };
	course?: { file: string; pages?: string };  // absent = the tutor's method
	exams: string[];       // "06.02.2026 A4b"
	written?: string;      // fingerprint of the text last written
	frozen?: "edited" | "deleted";
}
export interface FormulaSheet {
	path: string;
	enabled: boolean;
	language: "de" | "en";
	started: boolean;      // the block was written to `path` once
	nextId: number;
	handled: string[];     // keys of exam questions already collected
	entries: FormulaEntry[];
	error?: "missing" | "failed";
}
```

**Functions**
- `renderFormulaEntry(entry: FormulaEntry, language: "de" | "en"): string`
- `hasFormulaBlock(text: string, chatId: string): boolean`: true when either block comment of this chat is present.
- `syncFormulaFile(input: { text: string; chatId: string; sheet: FormulaSheet; tree: PlanTree }): { ok: true; text: string; sheet: FormulaSheet } | { ok: false }`. Inputs are not mutated.

**Format.** Each comment is alone on its line:
```markdown
<!-- lh:formulas CHAT_ID -->
<!-- lh:unit u4 -->
## Unit 4 · Zustandsraum

<!-- lh:topic sfb -->
### Zustandsregler: Eigenwertvorgabe, Ackermann

<!-- lh:entry f1 -->
#### Title

**Formeln:**
- $…$

**Rezept**
1. …

**Beispiel** (06.02.2026, A4b): …

**Quelle:** mitschrift_2.pdf, S. 23–24

**Kommt vor in:** 06.02.2026 A4b · 24.01.2024 A3
<!-- /lh:entry -->
<!-- /lh:formulas CHAT_ID -->
```
Labels, German / English: `Formeln` / `Formulas`, `Rezept` / `Recipe`, `Beispiel` / `Example`, `Quelle` / `Source`, `Kommt vor in` / `Appears in`, page prefix `S.` / `p.`. Without `course`: `Weg des Tutors, nicht aus deinen Unterlagen` / `Tutor's method, not from your course material`. The formulas line is left out when `formulas` is empty.

**Rules**
- Only comments between this chat's two block comments count. Another chat's block in the same file is foreign text.
- `started` false and no block in the text: append the block at the end, one blank line after existing text. `started` false with a block present: use that block.
- `{ ok: false }` when: `started` is true and the block is missing; a block comment is missing, doubled or in the wrong order; an entry has no end comment, or its id appears twice.
- Per entry, in this order:
  - `frozen` set → leave it.
  - `written` set, comment absent → `frozen: "deleted"`.
  - comment present, text neither matches `written` nor the current render → `frozen: "edited"`.
  - comment present, text matches `written`, render differs → replace in place, update `written`.
  - comment present, text equals the render → set `written`.
  - comment absent, `written` unset → insert, set `written`.
- Fingerprint: a stable hash of the text between the entry comments, with `\r\n` as `\n` and trailing whitespace trimmed (the FNV-1a in `src/core/course-notes.ts` `digestOf`; export it and reuse it).
- Insert position: after the topic's last entry. No such topic yet: inside its unit, before the first topic that comes later in `tree.nodes` order grouped by `tree.units`, else at the unit's end. No such unit yet: before the first unit that comes later in `tree.units`, else at the block's end. A plan without units has no unit headings. Unknown topics and units rank last. Existing headings are never moved, renamed or removed.
- A file that uses `\r\n` gets `\r\n` in inserted text.
- Nothing to change → the returned `text` is identical to the input.

**Tests.** New `tests/formula-file.test.ts`:
- Empty text + one entry gives exactly the German format above; the same entry in English gives the English labels; an entry without `course` shows the tutor line.
- Existing notes before and after the block are byte-identical after an insert and after an update.
- Entries for topics 3, 1, 2 added in three separate syncs end in plan order, under their unit headings; a plan without units has none.
- A new exam in `exams` updates an unedited entry in place. An edited entry keeps the owner's text and becomes `frozen: "edited"`. A deleted entry becomes `frozen: "deleted"` and does not return in the next sync.
- Free text the owner typed between two entries survives an insert into the same topic.
- Each `{ ok: false }` case above.
- An entry already in the file with `written` unset and identical text is adopted, not doubled.
- Two chats' blocks in one file: syncing one leaves the other byte-identical.
- A `\r\n` file stays `\r\n` throughout and an untouched entry there is not seen as edited.
- A second sync with no change returns identical text.

## Part 2 — Find answered exam questions and collect their recipes
Form: full

**Goal.** Plain code finds the exam questions the learner has answered. One model call turns a batch of them into new entries, or into an exam reference on an existing entry.

**Files.** New `src/core/formula-collect.ts` (pure), new `src/agent/subagents/formula-collector.ts` (worker). `config.ts` `ModelRole` gains `"formulaCollector"`; `src/core/settings.ts` `ROLE_SLOT` gains `formulaCollector: "strong"`. It does **not** join `BACKGROUND_MODEL_ROLES` (no new settings row).

**Uses from Part 1:** `FormulaEntry`, `FormulaSheet` (`src/core/contracts/formula-sheet.ts`).

**Functions**
```ts
export interface AnsweredExamQuestion {
	key: string;        // `${assistant message id}:${toolCallId}`
	nodeId?: string;    // the call's nodeId argument
	taught: string;     // teacher text above the question
	question: string;   // question + details
	solution: string;   // correctAnswer, plus explanation when the call has one
	answer: string;     // the learner's answer
	reply: string;      // the teacher's next reply
}
export function answeredExamQuestions(messages: readonly LhMessage[], material: CourseMaterial | undefined): AnsweredExamQuestion[];
export function formulaBatches(questions: readonly AnsweredExamQuestion[]): AnsweredExamQuestion[][];
export function buildFormulaPrompt(input: { questions: readonly AnsweredExamQuestion[]; tree: PlanTree; material: CourseMaterial; entries: readonly FormulaEntry[] }): { prompt: string; routes: NodeMethod[] };
export function formulaSubmitProblem(value: FormulaSubmit, ctx: { tree: PlanTree; routes: readonly NodeMethod[]; entries: readonly FormulaEntry[] }): string | null;
export function applyFormulaSubmit(sheet: FormulaSheet, value: FormulaSubmit, routes: readonly NodeMethod[], keys: readonly string[]): FormulaSheet;
// worker
export type FormulaCollector = (input: { chatId: string; questions: readonly AnsweredExamQuestion[]; tree: PlanTree; material: CourseMaterial; entries: readonly FormulaEntry[]; abortSignal: AbortSignal; onUsage?: (usage: Usage, model: string) => void }) => Promise<{ value: FormulaSubmit; routes: NodeMethod[] }>;
export function createFormulaCollector(deps: { engineFor: () => PiEngine | undefined }): FormulaCollector;
```
`FormulaSubmit` (TypeBox schema in `formula-collect.ts`):
```ts
{ language: "de" | "en";
  newEntries: Array<{ nodeId: string; title: string; formulas: string[]; steps: string[];
                      example: { source: string; text: string }; route: number | null; exams: string[] }>;
  seenAgain: Array<{ entryId: string; exam: string }> }
```

**Which questions count**
- Tools `quiz`, `probe`, `explain`, `recall`; not `ask_user_question`. The assistant message did not end in `error` or `aborted`.
- A later, non-error result with the same call id exists and is not a dismissal (`details.dismissed`).
- After that result, an assistant message that did not end in `error` or `aborted` has learner-facing text (`userFacingTextOf`).
- The teacher text above the question, or the call's arguments, name an exam: the base name of a ticked (`binding`) file with category `exam`, ignoring case, or a `dd.mm.yyyy` date found in the `source` of an exam pattern belonging to such a file.
- Order: transcript order. No exam file → empty list.

**Batches:** at most 6 questions and 40,000 characters (all text fields together) each; a single larger question is its own batch.

**Prompt content:** plan topics (`nodeId`, title, unit title); numbered course routes: the ticked course files' `methods` for the questions' topics and, for a question without a `nodeId`, all topics (a conflict with `chosen` gives only that file's route; an unresolved one gives all of them); existing entries (`id`, `nodeId`, title); exam patterns from the named exam files for the same topics, at most 20; then the questions.

**System prompt (exact text, for the owner's approval):**
> You maintain a student's formula sheet for a calculation exam. You get exam questions the student has answered, the model solution, the tutor's reply, and the routes the student's own lecture notes and script use.
>
> Collect only what is needed to solve an exam task of this kind: the formulas and the general step-by-step recipe. Leave out derivations, background, intermediate results and anything the task does not need. If a question is not about solving an exam task, or is a small side question, collect nothing for it. Submitting empty lists is a normal result.
>
> One entry is one recipe for one kind of task. If an existing entry already covers the task, do not write a new one: list it under seenAgain with the exam reference. A task with several parts can need several recipes.
>
> Follow the numbered course route, with its notation and order of steps, and give its number as route. Use the tutor's method only when no course route covers the task, and then set route to null. If several routes differ, use the one the tutor's reply follows.
>
> Write steps that work for any numbers. Name the condition when a formula only holds under one. The example is the answered exam task, solved as briefly as possible, with the numbers that matter. Use the correct solution, never the student's mistakes. Check every formula against the model solution and the course route before you submit.
>
> Write in the language of the lesson. Put all math in $…$.

**Submit tool:** `submit_formulas`, description `Submit the new recipes and the exam references for existing ones. Both lists may be empty.`, through `runSubmitAgent` with role `formulaCollector` and `maxTurns: 4`. No engine → throw `No model is configured for collecting formulas.`

**Validation** (`formulaSubmitProblem`, one sentence naming the field): `nodeId` in the plan; `route` null or a listed number whose topic is the entry's `nodeId`; `entryId` exists; title 1–120 characters on one line; 1–12 steps of at most 400 characters; at most 12 formulas of at most 300; example text 1–700, example source 1–80; at least one exam, each 1–80 characters; no field contains `<!--` or `-->`.

**Apply:** new entries get `f${nextId}`; `course` comes from the route (`file` = base name of its path, `pages` = its pages), never from model text; `seenAgain` adds the exam when it is not listed yet (frozen entries too, their file text stays); `keys` join `handled` without duplicates; `language` is taken from the submit only while `entries` is empty.

**Tests.** New `tests/formula-collect.test.ts` and `tests/formula-collector.test.ts` (faux engine, pattern: the extraction tests):
- Counts: an answered `explain` naming `RS_2526.pdf`; one naming only `06.02.2026`; file name in other case.
- Does not count: unanswered; answered but no teacher reply yet; reply ended in `error`; dismissed; `ask_user_question` listing the exam files; unticked exam file; a file with category `material`; a date that is in no exam pattern.
- Batches: 7 small questions → 6 + 1; one question of 50,000 characters alone.
- Prompt: a chosen conflict shows one route, an unresolved one both; existing entries are listed; another topic's routes are absent.
- Every validation rule rejects with a message; a valid value gives `null`.
- Apply: ids continue from `nextId`; `course` from the route; `route: null` leaves `course` absent; a repeated exam is not doubled; input sheet unchanged.
- Worker: an invalid submit followed by a valid one returns the valid one; no engine throws the text above; `resolveModelSpec("formulaCollector", …)` uses the strong slot.

## Part 3 — Store, queue, route and trigger
Form: full

**Goal.** A chat can have formula collecting turned on with a file. The queue then collects after each reply and writes the file.

**Uses:** Part 1 `syncFormulaFile`, `hasFormulaBlock`; Part 2 `answeredExamQuestions`, `formulaBatches`, `applyFormulaSubmit`, `createFormulaCollector`.

**Store**
- `ChatRecord.formulaSheet?: FormulaSheet`. `ChatStore.setFormulaSheet(id: string, sheet: FormulaSheet): void` like `setCourseMaterial`: throws `Chat not found: <id>`, leaves `updatedAt`, then emits `chats-changed`.
- `ChatSummary.formulaSheet?: { enabled: boolean; fileName: string; error?: "missing" | "failed" }`. `listChats` builds it and never carries the path, entries or handled keys.

**File access**, new `src/server/formula-file.ts`
- `readFormulaFile(path): { ok: true; text: string; realPath: string; mode: number } | { ok: false; error: "missing" | "failed" }`: follows symlinks; regular files only; strict UTF-8 that keeps a BOM (`new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`); not valid UTF-8 → `failed`.
- `writeFormulaFile(realPath, text, mode)`: `writeFileAtomicSync` on the real path with the file's own mode (`mode & 0o777`).

**Queue**, new `src/server/formula-sheet-queue.ts`: `createFormulaSheetQueue(deps: { chatStore; jobStore; collector: FormulaCollector; readFile; writeFile }): { kick(chatId: string): Promise<void>; cancel(chatId: string): void }`
- One run per chat. A `kick` during a run makes it look again at the end; all resolve when done. `kick` never rejects.
- A run: stop unless the chat exists, is not `practice`, the sheet is enabled and the plan has nodes. Read the file first. Missing or unreadable → save that `error` and stop, with no model call.
- Next sync entries left over from an earlier run. Then collect the questions whose key is not in `handled`, fewest failed attempts first, then transcript order, skipping a question after 3 failed attempts in this app run. Work through the batches one by one and stop at the first failure (`error: "failed"`).
- After each model call re-read the record. Sheet gone or disabled → drop the result. Otherwise apply it to the **fresh** sheet and save, then read the file again, sync, write it if changed, and save the synced sheet with `started: true`. Read-sync-write-save runs without an `await` in between. `{ ok: false }` → `error: "failed"`, file untouched.
- A fully successful run clears `error`. Save only when the sheet changed.
- Each batch has a job row: kind `pdf`, `toolCallId` `formula-sheet:<seq>:<chatId>`, activity `collecting formulas`, `registerJobAbort`, usage folded into the job like the job runner does; it ends as `done` or `error`. Ending the job in Background agents stops the run and counts as a failure. `cancel` stops it without setting `error`.
- `src/server/jobs.ts`: in `abortJob` and `recoverStaleJobs`, a running job with the prefix `formula-sheet:` becomes `status: "error"`, `error: "Formula collection was interrupted."`. It is never re-run and never sends the teacher a message.

**Trigger.** `src/server/chat-handler.ts`: create the queue with `createFormulaCollector({ engineFor: () => resolveEngine("formulaCollector") })`. In `onFinish`, after `persistTurn`, `if (!isAborted && record.kind !== "practice") void formulaSheetQueue.kick(chatId)`; start it in a later tick (`setImmediate`), so the reply's settlement never waits for it.

**Route.** New `app/api/chats/[id]/formula-sheet/route.ts`, `PUT`:
- `{ enabled: false }`: disables, keeps everything else, cancels the run. No sheet yet → 200 with `null`.
- `{ enabled: true, path?: string, create?: boolean }`: without `path`, the stored one. `create: true` makes an empty file when none exists (`wx`); an existing file is used as it is, **never emptied**.
- A file without this chat's block: `started: false`, and every entry loses `written` and `frozen`. With the block: state kept, `started: true`. Both clear `error`, then kick the queue.
- Answers `{ formulaSheet: <summary> | null }`. Errors: unknown chat 404 `Not found`; practice chat 400 `Practice chats have no formula file.`; bad body 400 `Expected { enabled: boolean, path?: string, create?: boolean }`; no path known, not absolute, not ending in `.md`, or inside the app's data folder (`PATHS.data`, real paths compared) 400 `Choose a .md file outside the app's data folder.`; missing 404 `File not found`; not a regular UTF-8 file 400 `This file can't be used.`

**Tests.** New `tests/formula-sheet-store.test.ts`, `tests/formula-sheet-queue.test.ts`, `tests/formula-sheet-route.test.ts`, `tests/formula-sheet-jobs.test.ts` (temp folders, fake collector):
- Store: round trip, `updatedAt` unchanged, one `chats-changed`, summary has only the three fields.
- Queue: two answered exam questions → the file has the entry and both keys are handled; a second kick makes no model call; a missing file makes no model call and sets `missing`; a failing collector sets `failed`, leaves the file and `handled` alone, and the next kick retries; after 3 failures the question is skipped and the next one is collected; disabling during a call writes nothing; a file edited during the call keeps that edit; a path changed during the call writes to the new file; a kick during a run picks up a new question; an aborted job stops the run; a practice chat does nothing.
- File: a non-UTF-8 file is refused and unchanged; a symlink stays a symlink and its target is updated; mode 600 stays 600; a BOM stays.
- Route: every answer and error above; `create` on an existing file keeps its content; a new file after an old one gets all entries again; re-picking the moved file keeps edited and deleted states.
- Jobs: abort and recovery end the job with the text above and add no message to the chat.
- Chat flow: a finished turn in an enabled chat kicks the queue; an aborted one does not.

## Part 4 — File dialog, menu item and docs
Form: light

**Goal.** The chat's right-click menu turns collecting on and off and picks the file.

**Uses from Part 3:** `PUT /api/chats/[id]/formula-sheet` with `{ enabled: false }` or `{ enabled: true, path?, create? }`; `ChatSummary.formulaSheet?: { enabled, fileName, error?: "missing" | "failed" }`.

**Desktop**
- New `electron/formula-file-picker.cjs`, `pickFormulaFile(event, mode, deps)`, with the same trust checks and deps as `electron/attachment-picker.cjs`. Mode `"new"`: `showSaveDialog(win, { defaultPath: "Formulas.md", filters: [{ name: "Markdown", extensions: ["md"] }] })`, with `.md` added when the result does not end in it (any case). Mode `"existing"`: `showOpenDialog(win, { properties: ["openFile"], filters: <same> })`. Other modes throw `Unsupported formula file picker mode.` Cancelled → `null`.
- `electron/main.cjs`: `ipcMain.handle("lh:formula-file:pick", …)` like `lh:attachment:pick`. `electron/preload.cjs`: `chooseFormulaFile: (mode) => ipcRenderer.invoke("lh:formula-file:pick", mode === "new" ? "new" : "existing")`. Type in `components/sidebar.tsx` `Window.lh`: `chooseFormulaFile?: (mode: "new" | "existing") => Promise<string | null>`.
- Update the two tests that pin the bridge's key list (`tests/file-path-preload.test.ts`, `tests/desktop-platform.test.ts`).

**Menu.** New `components/formula-menu-item.tsx`, used in `components/sidebar.tsx` directly after Archive, with the same button classes. Shown only when `window.lh?.chooseFormulaFile` exists and the chat is not `practice`.

| State | Row | Click |
|---|---|---|
| Never used, or off | `Collect formulas` | Shows the choices below it: `Continue with <fileName>` (only when a file is stored), `New file…`, `Existing file…` |
| On | `✓ Collect formulas` (lucide `CheckIcon`), `<fileName>` below in muted text | Turns it off |
| On, `failed` | same, second line `Last update failed` | Turns it off |
| On, `missing` | same, second line `File not found` | Shows `New file…`, `Existing file…`, `Turn off` |

- The row is a `menuitemcheckbox` with `aria-checked`. Test ids: `ctx-formulas`, `ctx-formulas-continue`, `ctx-formulas-new`, `ctx-formulas-existing`, `ctx-formulas-off`.
- A choice closes the menu and then opens the dialog. Cancelling sends nothing. `New file…` sends `create: true`. After the PUT the list is refreshed. A refused PUT shows the server's error text with `window.alert`.
- Update the "Rename, Archive, Export, Delete" ruling comments to "Rename, Archive, Collect formulas, Export, Delete" (2026-12-07).

**Docs**
- `docs/architecture.md`, after the **Archive (plan 040)** paragraph, a paragraph **Formula sheet (plan 049)**: what triggers a run, the strong-slot collector, file ownership (only unedited entries between the chat's comments change), the route, the `formula-sheet:` job prefix.
- `docs/plugin-api/contracts-chat.md`: the new `ChatRecord` and `ChatSummary` fields.
- `CONTEXT.md`: **Formula sheet**: "The learner's Markdown file outside the app that collects the recipes their answered exam tasks needed, sorted by unit and node. The learner's own changes in it always win." _Avoid_: Cheat sheet, export. **Recipe**: "One entry of the formula sheet: the formulas, general steps and one short solved example for one kind of exam task, following the course method." _Avoid_: Cookbook, worked example.

**Tests.** New `tests/formula-file-picker.test.ts` (pattern: `tests/attachment-picker.test.ts`: both modes, added `.md`, cancel, unknown mode, untrusted senders) and `tests/formula-menu-item.test.tsx`: each row of the table; hidden without the bridge and for practice chats; cancel sends no request; the exact PUT body for each choice; a refused PUT shows the error text.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`.

## Verification

- Gates: `npm run typecheck`, `npm run lint`, `npm test`.
- In the installed app, on the Regelungssysteme chat: turn it on with a new file; the already answered exam tasks appear by topic. Answer one more exam task; its recipe or exam reference appears after the teacher's reply, not before the answer. Edit one entry and delete another; both stay that way after the next task.
- The owner compares a few recipes with the Mitschrift.

## Status per part

| Part | Status |
|---|---|
| 1 The file | green 2026-12-07 |
| 2 Find and collect | green 2026-12-07 |
| 3 Store, queue, route, trigger | green 2026-12-07 |
| 4 Dialog, menu, docs | green 2026-12-07 |
| Build and install | held until 051 is done (one install for 049–051) |
