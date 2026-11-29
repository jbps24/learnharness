# 025 — Exam focus

Status: **approved** 2026-11-27.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged except those a part names as updated. Texts in the Texts section are **confirmed** and used verbatim. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 024; re-locate by symbol name.

## What this adds

The learner tells the tutor what their examiner focuses on, in their own words. Example (SpeechSignalProcessing): "Oral exam. The professor builds every question on the block diagrams: draw them and explain each block." The tutor teaches toward it, shapes checks like the exam, and practice sessions shape problems the same way.

## Owner decisions (2026-11-27)

1. Stored per teaching session with its course material; practice sessions created from that lesson inherit it (like course methods and exam patterns).
2. Entered in a text box **Exam focus** in the session's course panel in the sidebar; editable any time; a change reaches the tutor on the next turn.
3. Binding for emphasis and question style in teaching, checks and practice; it never overrides a course method.
4. Set or changed mid-lesson: applies from the next turn on (and to the coming passes of plan 024). The tutor may rewrite later units if the focus needs a node the plan lacks, but is not told to replan.

## Design

- `CourseMaterial.examFocus?: string` (`src/core/contracts/course.ts`), cap `EXAM_FOCUS_CAP = 1_500` chars, trimmed; empty = absent.
- One field everywhere: a practice session's own `examFocus` starts as the inherited text at creation (snapshot, like the other inherited material) and is editable in its own panel. Several source lessons with a focus: one line each, `{lesson title}: {text}`, joined by newlines, clipped to the cap.
- Wire-only marker `exam-focus` (`details: { text }`), built by `examFocusNotesFor(messages, material, kind)` in `src/core/course-notes.ts`: sent when a focus exists and the newest `exam-focus` marker in the live projection (`projectionHeads`) is absent or has other text — so it rides again after a unit cut, pass cut or compaction drops it. Text cleared while a focus marker is live → one removal note.
- Rides learner inputs on the same seam as the course notes in `src/server/chat-handler.ts`: teaching sessions in every phase (probe included, so planning sees it), and practice sessions.

## Texts (**confirmed** 2026-11-27)

- Panel label: `Exam focus`
- Placeholder: `What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."`
- Saved hint (after a save on blur): `Saved`; over the cap the save is refused with `Keep it under 1,500 characters.`
- Teaching note: `[Exam focus] What the learner's exam focuses on, in their words: "{text}". Teach toward it from here on: build and explain what it names as central, and shape your checks like the exam asks. It sets emphasis and question style; a [Course method] still sets the route. If it needs a node the plan lacks, add it to a later unit; otherwise keep the plan.`
- Practice note: `[Exam focus] What the learner's exam focuses on, in their words: "{text}". Shape problems like the exam asks, within the [Exam pattern] shapes where they exist. A [Course method] still sets the route.`
- Removal note: `[Exam focus] The learner removed the exam focus. Teach and check as before.`

## Part 1 — Exam focus in core

Form: full

- Rules this part implements (owner decisions 1, 3, 4): stored per teaching session with its course material; inherited by practice sessions built from it; binding for emphasis and question style, never overriding a course method; applies from the next turn on.
- `EXAM_FOCUS_CAP = 1_500`; the text is trimmed; empty means absent.
- Note texts (**confirmed** 2026-11-27, verbatim; `{text}` is the stored focus):
  - Teaching note: `[Exam focus] What the learner's exam focuses on, in their words: "{text}". Teach toward it from here on: build and explain what it names as central, and shape your checks like the exam asks. It sets emphasis and question style; a [Course method] still sets the route. If it needs a node the plan lacks, add it to a later unit; otherwise keep the plan.`
  - Practice note: `[Exam focus] What the learner's exam focuses on, in their words: "{text}". Shape problems like the exam asks, within the [Exam pattern] shapes where they exist. A [Course method] still sets the route.`
  - Removal note: `[Exam focus] The learner removed the exam focus. Teach and check as before.`
- Sending rule: a note is due when a focus exists and the newest `exam-focus` marker in the live projection (`projectionHeads`) is absent or carries other text; the removal note is due once when the text is cleared while a focus marker is live. Inheritance: several source lessons with a focus → one line each `{lesson title}: {text}`, joined by newlines, clipped to the cap.
- `src/core/contracts/course.ts`: `examFocus?`, `EXAM_FOCUS_CAP`.
- `src/core/course-notes.ts`: `examFocusNotesFor` (rules above), exported via `src/core/index.ts`.
- `src/core/course-practice.ts` `inheritCourseMaterial`: carries the joined focus (rule above).
- Register `exam-focus` wherever wire-only custom markers are listed (mirror `exam-pattern`: `native-messages.ts` neutral list, `unit-cut.ts` `withoutMarkers`, `input-events.ts` `failedResponseAtEnd` and retry lists, `view.ts` renders nothing).
- Tests: new `tests/exam-focus-notes.test.ts` (first send, no resend while live, resend after a cut drops it, changed text resends, removal note once, nothing without focus, teaching vs practice text), `tests/exam-focus-inherit.test.ts` (one lesson, two lessons joined with titles, cap clip, none).

## Part 2 — Route and turn seam

Form: full

- Over the cap the PATCH answers 400 with `Keep it under 1,500 characters.` (**confirmed**, verbatim).
- Notes ride learner inputs in teaching sessions in every phase (probe included) and in practice sessions.
- `app/api/chats/[id]/course/route.ts` PATCH: new body shape `{ examFocus: string }` (no `path`): trim, 400 over the cap with the text above, store (creating an empty `courseMaterial` when absent), emit `course-material-changed`. The other body shapes unchanged.
- `src/server/chat-handler.ts`: append `examFocusNotesFor(...)` on learner inputs for teaching (every phase) and practice turns, beside `courseNotesFor` / `practiceCourseNotesFor`.
- `app/api/chats/route.ts`: practice creation keeps the inherited `examFocus`.
- Tests: new `tests/exam-focus-route.test.ts`, `tests/exam-focus-turn-seam.test.ts`, `tests/exam-focus-practice-create.test.ts`.

## Part 3 — Panel field and docs

Form: light

- Texts (**confirmed** 2026-11-27, verbatim): label `Exam focus`; placeholder `What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."`; after a save on blur `Saved`; over the cap the route's error `Keep it under 1,500 characters.` is shown.
- `components/session-course-files.tsx`: `Exam focus` textarea under the file list (shown also with no files), loads from the course GET, saves on blur via the PATCH, shows `Saved` / the error.
- `CONTEXT.md`: term **Exam focus** (_Avoid_: exam instructions, professor notes). `docs/architecture.md`: one sentence beside course notes.
- Tests: new `tests/exam-focus-field.test.tsx`.

## Verification

- Gates per part; build + install as `after_plan`.
- Hand check: in SpeechSignalProcessing enter the block-diagram focus; the next teacher turn builds/explains via block diagrams and checks ask to draw/explain one; a practice session made from it shows the same text in its panel and poses diagram-shaped problems.

## Status per part

- Part 1: **green** 2026-11-27 (build-review/20261127-122805-025-part-1, full, 2 rounds).
- Part 2: **green** 2026-11-27 (build-review/20261127-153443-025-part-2, full, 3 rounds).
- Part 3: **green** 2026-11-27 after three `--issue` rounds (build-review/20261127-155711, -161749, -163300 not green; build-review/20261127-163734-025-part-3 green): a refresh never overwrites the field while focused or with unsaved edits; network failure shows `Couldn't reach the app. Try again.`; an unchanged blur saves nothing; test-setup-only edits to locked test lines accepted.
- Open: `src/server/compaction.ts` NOTE_TYPES (due-notes size estimate) does not list `exam-focus`.
- Run without after_plan on the owner's word (one build after plans 025–027).
