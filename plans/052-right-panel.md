# 052 — A right panel for side questions and exam notes

Status: **done** 2026-12-08, both parts green (full); installed as LearnHarness Local 2026-12-08 09:26. Merge through PR #14.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part in the form written under its heading (`execute-plan` skill). Build and install follow as the ladder's `after_plan` stage (`scripts/install-app.sh`).
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## Owner decisions (2026-12-08)

1. A button on the right side opens the pinned side-question panel without marking text.
2. The same panel hosts the side questions and the exam notes file; the learner switches back and forth. The switch exists only while exam notes are on for the session.
3. Opened by the button, Side questions shows the current step's conversation, ready to type, and has a list button for all earlier side conversations.
4. Exam notes are shown with real formulas, a jump list of topics and live updates. A button opens the `.md` file in the usual editor. No editing in the panel.

## Approach

The docked panel of plan 039 is extended. A second panel beside it would take more of the lesson's width, and a separate window would not switch back and forth.

Out of scope: editing in the panel, asking about marked text in the notes, Find in the notes, a floating notes window, a new keyboard shortcut.

## Part 1 — Correct notes format; read and open the file
Form: full

**Goal.** Formulas and page numbers in the exam notes file are written correctly, also in existing unedited entries. The app can read the file for display and open it in the learner's editor.

**Format** (`src/core/formula-file.ts`, `renderFormulaEntry`; the stored entries do not change)
- A formula without any `$` that contains `\`, `=`, `^` or `_` is trimmed and written as `$<formula>$`. Every other formula stays as it is. (Seen in the owner's file: all 85 formulas came without `$`.)
- `course.pages`: a leading page label is dropped before the own label is added: `S.`, `Seite`, `Seiten`, `p.`, `pp.`, `page`, `pages`, any case, repeated ones too. `S. 11–22` → `S. 11–22`, not `S. S. 11–22`. If nothing is left, only the file name is written.
- No migration: `syncFormulaFile` already rewrites unedited entries whose rendering changed, on the next run. Edited and deleted entries are left alone.

**Route** (`app/api/chats/[id]/formula-sheet/route.ts`): new `GET`. Unknown chat → 404. Practice chat or no sheet → `{ formulaSheet: null }`. Otherwise `{ formulaSheet: <summaryOf> , path }`. With `?text=1` and an enabled sheet, the file is read through `readFormulaFile`: `text` on success, else `readError: "missing" | "failed"`. `GET` never writes, never saves the record and never starts a collection.

**Desktop** (`electron/main.cjs`, `electron/preload.cjs`, the `window.lh` type beside `chooseFormulaFile`): `openFormulaFile(chatId)` → `lh:open-formula-file`. Same trust checks, request header and silent refusal as `lh:open-course-file`. The main process gets the path from `GET /api/chats/<id>/formula-sheet`, never from the renderer, and calls `shell.openPath` only for an enabled sheet whose path is absolute and ends in `.md`.

**Tests**
- New `tests/formula-file-format.test.ts`: a bare LaTeX formula is wrapped; one with `$` is unchanged; plain words are unchanged; each page label form, a doubled label and no label; a file written by the old renderer gets the new text in an unedited entry, while an edited one keeps every byte.
- New `tests/formula-sheet-get-route.test.ts`: 404; practice; no sheet; sheet off; text; missing file; the record and the file are unchanged after each `GET`.
- New `tests/electron-open-formula-file.test.ts`, in the style of `tests/open-course-file-main.test.ts`: opens an enabled sheet's path; refuses an untrusted sender, a sheet that is off, a relative or non-`.md` path and a failed request.
- Existing tests change only where they pin the old formula or page text, or the exact list of preload keys.

## Part 2 — The panel: button, side conversation list, exam notes
Form: full

**Goal.** A top-bar button opens and closes the right panel. The panel shows the side questions, with a list of earlier conversations, or the exam notes.

**Uses from Part 1:** `GET /api/chats/<id>/formula-sheet` → `{ formulaSheet: { enabled, fileName, error? } | null, path?, text?, readError? }` (`text` / `readError` only with `?text=1`), `window.lh.openFormulaFile(chatId)`.

**Button** (`components/chat.tsx`, last in the session's `TopBar`, every session kind): `PanelRightIcon`, `data-testid="side-panel-button"`, `aria-expanded`, label and hint `Open side panel` / `Close side panel`.
- Panel closed, a side question floating → it docks in the panel.
- Panel closed otherwise → the panel opens in the view used last (`localStorage` `lh:side-panel-view`, `"side"` or `"notes"`, read and written in try/catch). `notes` counts only while exam notes are on; the default is `side`. `side` opens the current step's conversation docked, with the input focused.
- Panel open → it closes: a running side dictation is finished into its draft, as `closeSideThread` does today.
- No lesson step yet (`currentSegmentId` is null): the button opens the notes when they are on and is disabled otherwise.

**Switch.** While `formulaSheet.enabled`, the panel starts with two tabs (`role="tablist"`): `Side questions` and `Exam notes`. Without exam notes there are no tabs and the panel looks as today, plus the list button.
- Switching keeps the side draft, a running side answer and both scroll positions (a view that was opened stays mounted, hidden). Switching to the notes finishes a running side dictation into its draft.
- Switching to `Side questions` with no conversation open opens the current step's one. The tab is disabled while there is no lesson step.
- Exam notes turned off while shown → back to the side conversation if one is open, else the panel closes.

**Existing ways to open a side question** (Ask on marked text, speech bubbles, Find, the shortcut):
- Panel closed: as today, floating.
- Panel open in either view: the conversation opens in the panel and the view becomes `Side questions`.
- Unpin floats the conversation and closes the panel.
- The shortcut `toggle-question-thread` with the notes shown switches to `Side questions`.
- Escape never closes the notes, and never closes a side conversation hidden behind them.

**List** (`components/side-thread-list.tsx`; docked panel only): a list button in the `SideThreadBody` header, label `All side conversations`. It replaces the conversation by a list of the threads that have messages, newest message first. A row shows the first learner message on one line and is marked when it is the open conversation. A click opens that conversation; the list button again goes back. Threads whose anchor is no longer a lesson step are left out. No threads → `No side conversations yet.`

**Notes** (`components/exam-notes-view.tsx`, pure part `components/exam-notes-sections.ts`)
- The panel header shows the file name, the topic list and a button `Open file` (only with the `openFormulaFile` bridge).
- `examNotesSections(text)`: drops the lines that hold only an `lh:` or `/lh:` comment and splits at `##` and `###` headings outside code fences and `$$` blocks. The whole file is shown, the learner's own text included.
- Each section is a memoized `MessageResponse` with `content-visibility: auto`. A streaming answer in the lesson must not render the notes again.
- Topic list: a native `<select>`, label `Jump to topic`, with the `##` and `###` headings in file order, `###` indented. Choosing one scrolls to it.
- The on/off state is read when the session opens and on `chats-changed` and a server resync. The text is read only while the notes are shown: on showing them, on the same events and on window focus. The same text causes no render, and an update keeps the scroll position. A late response of an older request or another session is ignored.
- Texts: empty file `Nothing collected yet. Answered exam tasks appear here.`; `missing` `File not found. Choose it again in the chat's right-click menu.`; `failed` or a failed request `The exam notes could not be read.` A failed refresh keeps text already shown.

**Panel** (`SideThreadPanel`): width, handle and limits stay. With the notes shown, its `aria-label` is `Exam notes`.

**Docs.** `docs/architecture.md`: the side-question paragraph (button, switch, list) and the **Formula sheet** paragraph (shown in the right panel, read-only). `CONTEXT.md`: new term **Side panel**: "The docked column right of the lesson. It shows a side conversation or the exam notes." _Avoid_: Right sidebar.

**Tests** (new files, new helpers)
- `tests/exam-notes-sections.test.ts`: marker lines dropped, other comments and own text kept; headings in a code fence do not split; text before the first heading; CRLF; empty text.
- `tests/side-panel-view.test.tsx`: every rule under **Button**, **Switch** and **Existing ways**; storage that throws.
- `tests/side-thread-list.test.tsx`: order, label, current row, opening one, the way back, left-out threads, the empty text.
- `tests/exam-notes-view.test.tsx`: formulas render as math; each text above; the topic list scrolls; `Open file` calls the bridge with the chat id and is absent without it; an event updates the text, the same text does not render again; nothing is read while the notes are hidden; a stale response is ignored.
- Existing side-thread tests keep passing unchanged.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`. LearnHarness Local must be closed. Then commit, push, branch CI, merge PR #14 (owner, 2026-12-07: "push it, merge into main").

## Verification

In the installed app, Regelungssysteme chat: the top-right button opens the panel with the current step. The list shows the earlier side conversations. `Exam notes` shows the recipes with real formulas and no "S. S.". Switching back keeps a half-typed question.

## Status per part

| Part | Status |
|---|---|
| 1 Format, read and open | green 2026-12-08 |
| 2 Panel, list, notes | green 2026-12-08 |
| Build and install | installed 2026-12-08 09:26 |
