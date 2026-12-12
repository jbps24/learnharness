# 059 — How I learn: one teaching profile across sessions

Status: **done** 2026-12-12, all three parts green; installed as LearnHarness Local 2026-12-12. Decisions, texts and forms approved 2026-12-12 (parts 1–2 full, part 3 light).

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Texts marked **confirmed** are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Why

Each chat builds its own picture of the learner (`learnerWide` in the lesson record) and starts with nothing. What the learner showed or said about how they like to be taught ("concrete examples, not general thoughts") is lost in the next chat. The learner wants to shape the teacher once and have every session follow it, while one course (e.g. one with old exam questions) can switch it off.

## Owner decisions (2026-12-12)

1. **One global list** of short entries, named **How I learn**, used in every chat (lessons and practice).
2. **The teacher keeps it current**: it adds an entry when the learner states a general wish or when a preference clearly shows; it may also change or remove entries. Changes take effect at once. Every change shows a note in the chat with an **Edit** button.
3. **The learner sees and edits it**: the chat's course panel in the sidebar shows the entries read-only with an **Edit** button; the dialog edits the list (add, change, delete, reorder). No Settings section.
4. **Merged with Exam focus**: the per-chat layer is the existing **Exam focus** box. Per chat there is a switch **Use in this chat** (on by default). No per-chat own list.
5. **Precedence**, strongest first: what the learner says in this chat → [Course method] / [Exam pattern] / [Exam focus] → How I learn.
6. **Switch off** in a chat: the teacher gets no list there and saves nothing from that chat.
7. **Practice sessions** work like lessons: same switch (it starts off when any source lesson had it off, else on); the practice teacher may change the list too.
8. The lesson record's `learnerWide` stays as it is.
9. **Language** (owner, 2026-12-12, after the parts ran): the teacher always writes entries in English; entries the learner writes may be in any language. The list's language never sets a chat's language. Applied to Part 2's texts by a `ladder run --issue`.

## Design

- **Store.** File `PATHS.data/how-i-learn.json`: `{ "version": 1, "revision": number, "entries": [{ "id": string, "text": string }] }`. At most `HOW_I_LEARN_MAX_ENTRIES = 20` entries, each trimmed, 1–`HOW_I_LEARN_ENTRY_CAP = 200` characters, no line breaks (collapsed to spaces). Ids are `e1`, `e2`, … (next free number, never reused while the entry exists). `revision` goes up by one on every change. Written with `writeFileAtomicSync`. A missing, unreadable or invalid file reads as an empty list (revision 0) and is never overwritten until the next real change.
- **Per-chat switch.** `CourseMaterial.howILearnOff?: true` (absent = on), stored like `examFocus`.
- **To the teacher.** A wire-only marker `how-i-learn` (`details: { text }`), built like `examFocusNotesFor`: sent when the switch is on, the list is non-empty, and the newest live `how-i-learn` marker is absent or has other text, so it rides again after a cut. Switched off, or list emptied, while a marker is live → one removal note. Rides learner inputs on the same seam as Exam focus in `src/server/chat-handler.ts`, lessons (every phase) and practice.
- **Tool** `how_i_learn` for the lesson and practice teacher, always in the tool list (so agy's resumable link is not broken by a changing tool set). Input: `{ action: "add" | "change" | "remove", id?: string, text?: string }`.
- **Live updates.** A change (tool or dialog) emits `how-i-learn-changed`; the sidebar panel and an open dialog re-read on it, like `course-material-changed`.

## Texts (**confirmed** 2026-12-12)

- Teaching and practice note (`{entries}` = one line per entry, `- {id}: {text}`):
  `[How the learner learns] How this learner wants to be taught and questioned, collected across all their sessions:\n{entries}\nFollow it wherever nothing more specific says otherwise: what the learner says in this chat, a [Course method], an [Exam pattern] or the [Exam focus] wins. The list's language never sets this chat's language: keep teaching in the language this chat uses. Keep it current with how_i_learn.`
- Removal note (switched off): `[How the learner learns] The learner switched this off for this chat. Do not follow the earlier list here and do not call how_i_learn.`
- Removal note (list emptied): `[How the learner learns] The list is empty now. Teach and question as before.`
- Tool description: `Keeps the learner's "How I learn" list current: general wishes about how they want to be taught and questioned, used in all their sessions. add: a new entry (text). change: replace entry id with text. remove: delete entry id. The learner sees every change in the chat and can edit the list. Write text in English.`
- Teacher prompt section (new `src/agent/prompts/teacher/32-how-i-learn.md`, practice prompt gets the same text):
  ```
  # How I learn — the learner's standing wishes

  The [How the learner learns] note lists how this learner wants to be taught and questioned, across all their sessions. Keep it current with how_i_learn:

  - Add an entry when the learner states a general wish about teaching or questioning ("give me concrete examples first", "ask me with numbers"), or when the same preference has shown clearly in at least three of their answers in this session (e.g. they solve example-based checks and stall on abstract ones).
  - Change an entry when the learner refines it; remove it when they contradict it.
  - Only general wishes about how to teach and question. Not subject content, not facts about this course or its exam (those belong in the Exam focus), not a one-off request about the current question.
  - Each entry is one short instruction to a teacher, in English, at most 200 characters, whatever language this chat uses. The list's language never changes the language you teach in.
  - Do not ask whether to save. Save and go on; the learner sees every change.
  ```
- Tool replies: `Added {id}.` / `Changed {id}.` / `Removed {id}.`; errors: `Unknown entry id: {id}`, `Text is required for add and change.`, `Keep each entry under 200 characters.`, `The list is full (20 entries). Change or remove an entry first.`, `How I learn is switched off in this chat.`
- Sidebar panel (above Exam focus): heading `How I learn`; switch `Use in this chat`; empty list: `Nothing yet. The teacher adds what it learns about how you like to learn, or add your own.`; button `Edit`.
- Dialog: title `How I learn`; hint `Applies to all your chats. A chat's Exam focus wins where they disagree.`; per row a text field, `Move up`, `Move down`, `Delete`; button `Add`; buttons `Save` / `Cancel`; errors `Keep each entry under 200 characters.`, `At most 20 entries.`, `The list changed while you were editing. Close and reopen to see the new list.`
- Chat note (tool card): `How I learn: added “{text}”` / `How I learn: changed “{old}” → “{text}”` / `How I learn: removed “{text}”`, with button `Edit`.

## Part 1 — Store, route and per-chat switch

Form: full

Result: GREEN 2026-12-12 (full ladder, run build-review/20261212-184650-059-part-1, 32m). Implementer choices: new ids are highest in use + 1; a stale revision gives 409 before validation; plugin-api reference docs regenerated (howILearnOff, how-i-learn-changed).

Rules this part implements (copied from Design/Texts, **confirmed**):
- File `PATHS.data/how-i-learn.json`: `{ "version": 1, "revision": number, "entries": [{ "id": string, "text": string }] }`. At most 20 entries, each trimmed, 1–200 characters, line breaks collapsed to one space. Ids `e1`, `e2`, … (next free number; an id is never reused while that entry exists). `revision` +1 on every change. Written with `writeFileAtomicSync`. Missing, unreadable or invalid file → empty list, revision 0, and the file is not overwritten until the next real change.
- Every change (tool or dialog) emits `how-i-learn-changed`.
- Error texts (verbatim): `Unknown entry id: {id}`, `Text is required for add and change.`, `Keep each entry under 200 characters.`, `The list is full (20 entries). Change or remove an entry first.`; dialog/route only: `At most 20 entries.`, `The list changed while you were editing. Close and reopen to see the new list.` (409).
- Per-chat switch `CourseMaterial.howILearnOff?: true` (absent = on). Practice sessions: off when any source lesson had it off.

- `src/core/contracts/how-i-learn.ts` (new): `HowILearnEntry`, `HowILearn` (`revision`, `entries`), `HOW_I_LEARN_MAX_ENTRIES = 20`, `HOW_I_LEARN_ENTRY_CAP = 200`, pure `normalizeEntryText` (trim, line breaks → one space) and `validateEntries`. Exported via `src/core/index.ts`.
- `src/server/how-i-learn.ts` (new): `readHowILearn()`, `applyHowILearn(change)` for tool changes (`add` / `change` / `remove`, returns the old and new text or an error string from the Texts section), `replaceHowILearn(entries, expectedRevision)` for the dialog (new ids for rows without one; refused with the "changed while you were editing" error when `expectedRevision` differs). All writes bump `revision` and emit `how-i-learn-changed`. File rules from Design.
- Route `app/api/how-i-learn/route.ts` (new): `GET` → `{ revision, entries }`; `PUT { revision, entries: [{ id?, text }] }` → saved list, or 400 with the error text, or 409 for the revision conflict. Same-origin guard as the other settings routes.
- `CourseMaterial.howILearnOff?: true` (`src/core/contracts/course.ts`). `PATCH /api/chats/[id]/course` accepts `{ howILearn: boolean }` on its own (like `{ examFocus }`): `false` stores `howILearnOff: true`, `true` removes it; emits `course-material-changed`. A chat without course material gets `{ files: [], methods: [], conflicts: [] }` plus the field, as Exam focus does.
- `src/core/course-practice.ts` `inheritCourseMaterial`: `howILearnOff: true` when any source lesson has it.
- Tests (new): `tests/how-i-learn-store.test.ts` (empty/missing/corrupt file, add/change/remove, caps, line breaks, ids not reused while present, revision, conflict), `tests/how-i-learn-route.test.ts` (GET, PUT ok, 400 texts, 409), `tests/how-i-learn-switch.test.ts` (PATCH on/off, no material yet, practice inheritance).

## Part 2 — The teacher sees and keeps the list

Form: full

Result: GREEN 2026-12-12 (full ladder, run build-review/20261212-191915-059-part-2, 55m). Practice gets the section as src/agent/prompts/practice/20-how-i-learn.md; `kind` does not change the note text. Two full `npm test` runs hit the 300 s hang guard (both after GraphContextCard), later runs passed. Language rule (decision 9) applied by `ladder run --issue`, run build-review/20261212-205202-059-part-2, GREEN.

Rules this part implements (copied from Design/Texts, **confirmed**, verbatim):
- Sending rule: a note is due when the chat's switch is on (`CourseMaterial.howILearnOff` absent), the list is non-empty, and the newest `how-i-learn` marker in the live projection (`projectionHeads`) is absent or carries other text (so it rides again after a unit cut, pass cut or compaction). Switched off while a marker is live → the switched-off removal note once. List emptied while a marker is live → the emptied note once. Marker `details: { text }`.
- Teaching and practice note (`{entries}` = one line per entry, `- {id}: {text}`):
  `[How the learner learns] How this learner wants to be taught and questioned, collected across all their sessions:\n{entries}\nFollow it wherever nothing more specific says otherwise: what the learner says in this chat, a [Course method], an [Exam pattern] or the [Exam focus] wins. The list's language never sets this chat's language: keep teaching in the language this chat uses. Keep it current with how_i_learn.`
- Removal note (switched off): `[How the learner learns] The learner switched this off for this chat. Do not follow the earlier list here and do not call how_i_learn.`
- Removal note (list emptied): `[How the learner learns] The list is empty now. Teach and question as before.`
- Tool `how_i_learn`, always in the lesson and practice tool sets (also when switched off). Input `{ action: "add" | "change" | "remove", id?: string, text?: string }`. Description: `Keeps the learner's "How I learn" list current: general wishes about how they want to be taught and questioned, used in all their sessions. add: a new entry (text). change: replace entry id with text. remove: delete entry id. The learner sees every change in the chat and can edit the list. Write text in English.`
- Tool replies: `Added {id}.` / `Changed {id}.` / `Removed {id}.`; errors: `Unknown entry id: {id}`, `Text is required for add and change.`, `Keep each entry under 200 characters.`, `The list is full (20 entries). Change or remove an entry first.`, `How I learn is switched off in this chat.`
- Prompt section, file `src/agent/prompts/teacher/32-how-i-learn.md` (the practice teacher prompt gets the same text):
  ```
  # How I learn — the learner's standing wishes

  The [How the learner learns] note lists how this learner wants to be taught and questioned, across all their sessions. Keep it current with how_i_learn:

  - Add an entry when the learner states a general wish about teaching or questioning ("give me concrete examples first", "ask me with numbers"), or when the same preference has shown clearly in at least three of their answers in this session (e.g. they solve example-based checks and stall on abstract ones).
  - Change an entry when the learner refines it; remove it when they contradict it.
  - Only general wishes about how to teach and question. Not subject content, not facts about this course or its exam (those belong in the Exam focus), not a one-off request about the current question.
  - Each entry is one short instruction to a teacher, in English, at most 200 characters, whatever language this chat uses. The list's language never changes the language you teach in.
  - Do not ask whether to save. Save and go on; the learner sees every change.
  ```

- `src/core/course-notes.ts`: `howILearnNotesFor(messages, entries, off, kind)` with the sending rules from Design and the note texts above; exported via `src/core/index.ts`.
- `src/server/chat-handler.ts`: append it next to `examFocusNotesFor` for lessons (every phase) and practice.
- Register `how-i-learn` wherever wire-only markers are listed (mirror `exam-focus`: `native-messages.ts`, `unit-cut.ts` `withoutMarkers`, `input-events.ts` failed-response and retry lists, `compaction.ts` `NOTE_TYPES` if exam-focus is there, `view.ts` renders nothing).
- `src/agent/tools/how-i-learn.ts` (new): the `how_i_learn` tool (description and replies above in this part), calls `applyHowILearn`; refuses with the switched-off text when the chat has `howILearnOff`. Tool result `details`: `{ action, id, text?, previous? }` for the chat card. Added to the lesson and practice teacher tool sets in `src/agent/tools.ts`.
- Prompt: `src/agent/prompts/teacher/32-how-i-learn.md` with the section above in this part; the practice teacher prompt gets the same text.
- Tests (new): `tests/how-i-learn-notes.test.ts` (first send, no resend while live, resend after a cut, changed list resends, switched-off note once, emptied note once, nothing when off from the start, lesson and practice), `tests/how-i-learn-tool.test.ts` (each action, each error, switched off, details shape), prompt test that the teacher and practice system prompts contain the section.

## Part 3 — Sidebar panel, dialog and chat note

Form: light

Result: GREEN 2026-12-12 (light ladder, run build-review/20261212-201344-059-part-3 not green: an existing fetch-counting test and 3 type errors in the new UI test; fixed by `ladder run --issue`, run build-review/20261212-203755-059-part-3, GREEN). Card renderer registered in components/artifacts/index.ts. after_plan install ok.

Texts this part uses (copied from Texts, **confirmed**, verbatim):
- Sidebar panel (above Exam focus): heading `How I learn`; switch `Use in this chat` (PATCH `/api/chats/[id]/course` with `{ howILearn: boolean }`); empty list: `Nothing yet. The teacher adds what it learns about how you like to learn, or add your own.`; button `Edit`.
- Dialog: title `How I learn`; hint `Applies to all your chats. A chat's Exam focus wins where they disagree.`; per row a text field, `Move up`, `Move down`, `Delete`; button `Add`; buttons `Save` / `Cancel`; errors (from the route) `Keep each entry under 200 characters.`, `At most 20 entries.`, `The list changed while you were editing. Close and reopen to see the new list.` Data: `GET /api/how-i-learn` → `{ revision, entries: [{ id, text }] }`; `PUT { revision, entries: [{ id?, text }] }` → saved list, 400 with error text, 409 on a revision conflict. The panel and the dialog re-read on the `how-i-learn-changed` event.
- Chat note (tool card for `how_i_learn`; result `details` is `{ action, id, text?, previous? }`): `How I learn: added “{text}”` / `How I learn: changed “{previous}” → “{text}”` / `How I learn: removed “{previous}”`, each with button `Edit` (opens the dialog).

- `components/session-course-files.tsx`: a `How I learn` block above Exam focus: the switch (PATCH from Part 1), the entries read-only, the `Edit` button; re-reads on `how-i-learn-changed`.
- `components/how-i-learn-dialog.tsx` (new): the dialog (texts above), loads on open, `PUT` with the loaded revision, shows the route's error texts; re-reads when `how-i-learn-changed` arrives while there are no unsaved edits.
- Chat card: a builtin renderer for `how_i_learn` in the `artifactRenderers` map (`components/plugin-renderers.tsx` route) showing the chat note texts and `Edit`; an error result shows nothing beyond the generic fallback.
- Docs: a short "How I learn" paragraph in `docs/getting-started.md` (or the doc that explains Exam focus): what it is, that the teacher keeps it, where to edit it, the per-chat switch and that Exam focus wins.
- Tests (new): panel shows entries / empty text / switch state and PATCHes; dialog add, edit, delete, reorder, cap errors, 409 text; chat card texts for add/change/remove and the Edit button.

## After the plan

Commit each part, then the ladder's `after_plan` builds and installs LearnHarness Local.

## Verification

- Ladder gates per part (mutants for Parts 1 and 2).
- Manual, in the installed app: in a lesson say "Gib mir bitte immer zuerst ein konkretes Beispiel". Expect the chat note `How I learn: added …`, the entry in the course panel, and in a new chat the teacher leading with an example. Switch it off in one chat: that chat's teacher stops following it, the other chats keep it. Edit in the dialog while a chat is open: the next turn follows the edit.
