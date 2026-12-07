# 051 — The formula sheet also collects knowledge questions, and marks what went wrong

Status: **approved** 2026-12-07 (both parts full). **Done** 2026-12-07, both parts green; installed as LearnHarness Local 2026-12-07 23:29.

## Owner decisions (2026-12-07)

1. Besides recipes, the file collects open knowledge questions from old exams, with a short answer.
2. Only exam questions the owner has answered in the chat, calculations and knowledge questions alike.
3. The file always holds the **correct** solution, also when the owner's answer was wrong. A question answered wrong gets a visible tag.
4. The tag belongs to the question, not to one exam: when the same question (or the same kind of calculation) comes up again, also in another exam, and the owner answers it correctly, the tag is overridden.
5. The file is organised by topic, never by exam. Slightly different questions from several exams are merged into one entry that holds what all of them need. Exam questions differ slightly very often: new information is always appended, and nothing already collected is replaced or dropped.
6. The teacher keeps re-asking as it does today; no change to the teacher.

## Part 1 — Question entries and marks in the file
Form: full

**Goal.** The formula file (plan 049) can hold question entries below a topic's recipes, and shows a status line on each entry the learner got wrong.

**Types** (`src/core/contracts/formula-sheet.ts`; all optional, records from plan 049 stay valid without migration)
- `FormulaEntry.kind?: "question"` (absent = recipe), `FormulaEntry.question?: string`, `FormulaEntry.answer?: string`. A question entry has empty `formulas` and `steps`, an empty `title`, and `example: { source: "", text: "" }`.
- `FormulaEntry.mark?: "open" | "later"`: one per entry, whatever exam the question came from. `FormulaEntry.markedAt?: number`: the time of the newest answer judged right or wrong.
- `FormulaEntry.variants?: Array<{ text: string; exam: string }>`: what a slightly different exam task added to the entry.
- `docs/plugin-api/contracts-formula-sheet.md` lists the new fields.

**Format** (`src/core/formula-file.ts`). `renderFormulaEntry` for a question entry, German / English labels `F` / `Q`, `A` / `A`; source and exam lines as in recipes:
```markdown
**F:** Was versteht man unter einem flachen Ausgang?

**A:** …

**Quelle:** mitschrift_2.pdf, S. 30

**Kommt vor in:** 11.12.2024 A6a

**Stand:** ⚠ noch nicht richtig beantwortet
```
- Both kinds show their variants after the answer (questions) or the example (recipes): a line `**Varianten**` / `**Variants**`, then one bullet per variant, `- <text> (<exam>)`. No variants, no heading.
- Both kinds end with the line `**Stand:** ` / `**Status:** ` when they have a mark: `open` → `⚠ noch nicht richtig beantwortet` / `⚠ not answered correctly yet`; `later` → `✓ erst falsch, später richtig` / `✓ wrong at first, right later`. No mark, no line.
- `syncFormulaFile`: a topic's question entries go below the line `<!-- lh:questions NODE_ID -->` followed by `#### Wissensfragen` / `#### Knowledge questions`, inserted after the topic's last entry whenever the topic has a question to add and no such line. New recipes of that topic go before that line, new questions after the topic's last question. All other rules of the function stay: edited and deleted entries are left alone, foreign text is never touched.

**Tests** (new `tests/formula-questions-file.test.ts`): exact text of a question entry in both languages; each status line in both languages on both kinds; variants on both kinds, and a variant added to an unedited entry updates it in place; a recipe added after a question lands above the questions heading; a second question lands below the first; a topic with only questions; a changed mark updates an unedited entry and leaves an edited one; a plan-049 record without the new fields renders exactly as before.

## Part 2 — Collect questions and judge the answer
Form: full

**Goal.** The collector also returns knowledge questions and says whether the learner's answer was right. The app turns that into marks.

**Uses from Part 1:** `FormulaEntry.kind/question/answer/mark/markedAt/variants`.

**`src/core/formula-collect.ts`** — `FormulaSubmit` becomes:
```ts
{ language: "de" | "en";
  results: Array<{ from: number; result: "right" | "wrong" | "unclear" }>;   // one per given question
  newEntries: Array<{ nodeId; title; formulas; steps; example; route; exams: Array<{ exam: string; from: number }> }>;
  newQuestions: Array<{ nodeId: string; question: string; answer: string; route: number | null; exams: Array<{ exam: string; from: number }> }>;
  seenAgain: Array<{ entryId: string; exam: string; from: number; variant?: string }> }
```
`from` is the 1-based number of the question in the prompt.
- Prompt: existing entries now also show their kind, title or question, and exam references; entries of the given questions' topics show their full content with variants. An entry the learner edited is marked `locked`, a deleted one `removed`.
- Validation, added to the existing rules: exactly one result per given question; every `from` is a given number; `question` 1–600 characters, `answer` 1–900, `variant` 1–500; no variant on a `locked` or `removed` entry; no limit on the number of variants per entry; the `<!--` / `-->` rule covers both; the `nodeId`, `route` and exam rules are the same as for recipes.
- `seenAgain` with a `variant` adds `{ text, exam }` to the entry, unless the same text is already there.
- `AnsweredExamQuestion` gains `at: number`, the `timestamp` of the question's tool result message. `applyFormulaSubmit` gets the batch's questions instead of only their keys; its caller in `src/server/formula-sheet-queue.ts` passes the batch.
- The mark, per entry: take every judged question that the submit links to the entry (its own `exams`, or `seenAgain`), oldest `at` first. Skip one not newer than `markedAt`. `wrong` → `open`; `right` on `open` → `later`; `right` otherwise → unchanged; each sets `markedAt`. `unclear` changes nothing. So a right answer clears the tag also when it came from another exam, and an older answer collected late never brings it back.

**System prompt** (`FORMULA_COLLECTOR_INSTRUCTIONS` in `src/agent/subagents/formula-collector.ts`). Paragraphs 2 ("Collect only what is needed …") and 3 ("One entry is one recipe …") are replaced by the first four paragraphs below. The fifth one goes in front of the last paragraph ("Write in the language of the lesson. …"), as its first sentence. Paragraphs 1, 4 and 5 stay. The tool description becomes "Submit one result per question, the new recipes and knowledge questions, and the exam references for existing entries. The lists of entries may be empty." Exact text:
> Collect two things. For a calculation task: the formulas and the general step-by-step recipe, under newEntries. For a knowledge question (explain, define, name, justify without calculating): the exam's question and a short answer, under newQuestions. Leave out derivations, background, intermediate results and anything the exam does not ask for. If a question is not an exam task, or is a small side question, collect nothing for it. A task with several parts can need several recipes and questions.
>
> The sheet is organised by topic, not by exam. Exams ask the same thing in slightly different ways: keep one entry for it. If an existing entry covers the task, list it under seenAgain instead of writing a new one. If the task also needs something that entry does not say yet (another case, condition, twist or sub-question), add it there as variant: one or two sentences with the difference and what to do or answer. Exam questions differ slightly very often, so compare closely and never drop new information; leave the variant out only when the entry already says it. Merge tasks from the given questions in the same way: one entry whose content covers all of them. Write a new entry only for a different recipe or a different question. When the exam task is already among an entry's references, repeat the reference exactly as written there.
>
> A locked entry was edited by the student and cannot get a variant: if the task adds something important, write a new entry for that addition only. For a removed entry, collect nothing.
>
> For every given question, judge the student's own answer by the model solution and the tutor's reply: right, wrong or unclear. Right means the result and the reasoning asked for are correct; slips in notation don't matter. "I don't know", giving up or a partly wrong answer is wrong. Use unclear when the student skipped the question or wrote about something else. The judgment never changes what you write: entries always hold the correct solution.
>
> Write a knowledge answer the way it would earn full points in the exam: usually one to three sentences, in the terms of the course material.

**Menu** (`components/formula-menu-item.tsx`): the label `Collect formulas` becomes `Collect exam notes`. Test ids stay. New files are offered as `Exam notes.md` (`electron/formula-file-picker.cjs`).

**Docs:** `docs/architecture.md` **Formula sheet** paragraph: question entries, variants, marks. `CONTEXT.md`: **Formula sheet** now "collects the recipes and knowledge questions of the exam tasks they have answered"; new term **Exam mark**: "The status line of a formula-sheet entry: not answered correctly yet, or wrong at first and right later. A right answer to the same question in any exam overrides it." _Avoid_: Score, grade.

**Tests:** new `tests/formula-questions-collect.test.ts`: every new validation rule; each mark transition, including `later` → `wrong` → `open`; wrong in one exam, then right on the same entry from another exam → `later`; wrong then right within one batch → `later`; an older wrong answer collected after a newer right one leaves the mark; a question entry takes its source from the route; a wrong answer still stores the submitted solution; `seenAgain` with a variant extends the one entry and adds the exam, without a variant only the exam; the same variant text is not added twice; a 12th variant is appended and the first 11, the answer and the steps stay unchanged; a locked or removed entry rejects a variant; the prompt shows full content for the questions' topics and only title and references for others. Existing plan-049 tests change only where they pin the submit shape, the menu label or the default file name.

## Last stage — build and install (the ladder's `after_plan`)

`scripts/install-app.sh`.

## Verification

Plan 049 was installed on 2026-12-07 at 19:55, but the option was not turned on in any chat when this plan started (checked 22:37), so no formula file exists under the old rules.

In the installed app: two exams that ask nearly the same thing give one entry with both exam references and a variant line. Then answer a knowledge question from an old exam wrong. It appears under Wissensfragen with the correct answer and ⚠. Answer the same question correctly, from this or another exam: ⚠ turns into ✓.

## Status per part

| Part | Status |
|---|---|
| 1 Question entries and marks | green 2026-12-07 |
| 2 Collect and judge | green 2026-12-07 |
| Build and install | installed 2026-12-07 23:29 |
