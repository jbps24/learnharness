# 060 — How I learn and Exam focus as pop-ups

Status: **done** 2026-12-13, Part 1 green (light). Built; not installed yet (LearnHarness Local was running).

## Starting a session on this plan

1. Until the Status line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Texts marked verbatim are used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`.
## Context

The sidebar block under each chat (`components/session-course-files.tsx`) now shows **How I learn** (the whole list, the switch and Edit) and **Exam focus** (a 3-row text box) open all the time. That is too much space by default. The owner wants both to work like a file's ⓘ: one short line in the sidebar, and a pop-up for the rest. The pop-up is the same centered `HostDialog` that `CourseFileDetailsDialog` uses.

## Owner decisions (2026-12-13)

1. **Sidebar row:** label, short state, then ⓘ, one line each. Only the ⓘ opens the pop-up.
2. **How I learn pop-up:** one pop-up holding the switch `Use in this chat` at the top and the existing editor below it (rows, Move up/down, Delete, Add, Cancel/Save). There is no second dialog.
3. **Switch:** saves for this chat right away, as today. Cancel only drops unsaved list edits.
4. **Exam focus pop-up:** a text box with **Save** and **Cancel**. Text is stored only on Save. Cancel or Esc drops the edit. An error shows in the pop-up and keeps it open.

## Part 1 — Sidebar rows and the two pop-ups

Form: light

Result: GREEN 2026-12-13 (light ladder, run build-review/20261213-094857-060-part-1 not green: fixer edited locked test helpers; `ladder run --issue` accepted them and fixed a Save landing after Cancel/Esc and the empty-list text flashing while loading; run build-review/20261213-101400-060-part-1, GREEN). after_plan built the app but did not install it: LearnHarness Local was running.

Texts (proposed, approved with this plan; verbatim):
- **How I learn row:**
  - `How I learn · on · {n}` when the switch is on, `How I learn · off · {n}` when it is off. `{n}` is the number of entries.
  - ⓘ button with aria-label `Open How I learn`.
- **Exam focus row:**
  - `Exam focus · set` when the trimmed focus is non-empty, `Exam focus · not set` otherwise.
  - ⓘ button with aria-label `Open Exam focus`.
- **How I learn pop-up:**
  - Title `How I learn`, then the switch `Use in this chat` (`role="switch"`, `aria-checked`).
  - Then the existing hint, rows, buttons and error texts, all unchanged.
  - The empty-list text `Nothing yet. The teacher adds what it learns about how you like to learn, or add your own.` moves into the pop-up and shows when there are no rows.
- **Exam focus pop-up:**
  - Title `Exam focus`.
  - The textarea (6 rows) with the existing placeholder `What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."`.
  - Under it the counter `{length} / 1500`.
  - Buttons `Cancel` / `Save`.
  - Errors: the route's text (e.g. `Keep it under 1,500 characters.`), or `Couldn't reach the app. Try again.`.

Changes:
- **`components/session-course-files.tsx`:**
  - Replace the How I learn block and the Exam focus `<label>`/textarea with the two rows. They still render with no files, under the file list, How I learn above Exam focus.
  - The row's state uses the same sources as today: `howEntries`, `howOn` (`switchOverride ?? !howILearnOff`), and `data.material?.examFocus`.
  - Remove the blur-save state (`focusFocusedRef`, `savedFocusRef`, `focusStatus` / `Saved`). The sidebar no longer edits the focus.
- **`components/how-i-learn-dialog.tsx`:**
  - New optional prop `chatSwitch?: { on: boolean; onToggle: () => void }`. When it is given, the switch shows under the title.
  - The sidebar passes `howOn` / `toggleHowILearn`, so the switch's PATCH and rollback stay in the sidebar as today.
  - The chat card ([how-i-learn-card.tsx](components/artifacts/how-i-learn-card.tsx)) has no chat id, so it passes no switch and its Edit opens the list only.
- **`components/exam-focus-dialog.tsx` (new):**
  - Built on `HostDialog` like `HowILearnDialog`. Props: `{ open, chatId, focus, onClose }`.
  - On open it copies `focus` into its draft. While the learner has not edited, a new `focus` prop (from `course-material-changed`) replaces the draft. After an edit it is kept (the same dirty rule as `HowILearnDialog`).
  - **Save:**
    - Sends `PATCH /api/chats/{chatId}/course` with `{ examFocus: draft }`.
    - On 2xx it closes.
    - On an error it shows the route's `error`, or the fallback text, and stays open.
    - A reply for a chat that is no longer the open one is ignored.
  - **Cancel and Esc** close without saving.
- **`docs/getting-started.md` and `docs/architecture.md`:** the panel and How I learn sentences say a row with ⓘ opens a pop-up, the focus saves with Save, and the switch sits in the How I learn pop-up.
- **Tests:**
  - New `tests/course-panel-popups.test.tsx` with new helpers only. It covers:
    - Row texts: on/off/count, set/not set, and the rows with no files.
    - ⓘ opens each pop-up.
    - In the How I learn pop-up: the switch PATCHes right away and rolls back on failure; Cancel keeps the switch change.
    - The empty-list text.
    - The card's Edit pop-up has no switch.
    - Exam focus: Save PATCHes the text and closes; an error stays open with the text; Cancel and Esc send nothing.
    - A server update replaces an untouched draft and keeps an edited one.
    - The counter.
  - Existing tests that pin the old always-open layout are updated to open the pop-up first, or removed where only blur-save behavior is tested:
    - `tests/exam-focus-field.test.tsx`
    - `tests/exam-focus-refresh.test.tsx`
    - `tests/exam-focus-save-guards.test.tsx`
    - `tests/how-i-learn-ui.test.tsx`
    - `tests/session-course-files.test.tsx`
  - All other tests stay unchanged.

Gates: `npm run typecheck`, `npm run lint`, `npm test`. The ladder's `after_plan` then builds and installs LearnHarness Local.

## Verification

- Ladder gates (light form: no mutants).
- In the installed app:
  - A chat's sidebar block shows `Files (n)`, then two one-line rows.
  - ⓘ on How I learn opens the pop-up. Flipping the switch updates the row at once. Editing an entry and pressing Save updates the count.
  - ⓘ on Exam focus opens the pop-up. Typing and pressing Cancel leaves the row as it was. Typing and pressing Save sets the row to `· set`, and the next teacher turn gets the `[Exam focus]` note.
