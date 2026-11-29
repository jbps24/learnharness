# 031 — Antigravity: a tool call written into the answer text triggers the Sonnet retry

Status: **approved** 2026-11-29.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run the part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged. The part carries its own texts and rules. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 030; re-locate by symbol name.

## What this fixes

On 2026-11-29 a lesson answer from Gemini 4 Hydrogen (agy) ended with raw text: `[tool call explain] {"correctAnswer":"…`. The JSON was cut off and the `question` field was missing, so no check card appeared.

agy returns `structured_output = { text, toolCalls }`. Gemini wrote the call into `text` and left `toolCalls` empty. Plan 005's guard (`inventedTurns` in `src/agent/antigravity/stream.ts`) checks only `result.response`, agy's free prose, so this run counted as usable. From now on the envelope's `text` is checked too.

## Owner decision (2026-11-29)

1. A tool call written into the answer text makes the run unusable, the same as plan 005's invented turns. The one retry goes to Claude Sonnet 5.5. If the retry fails too, the turn ends with the existing `ANTIGRAVITY_NO_ANSWER`.

## Part 1 — Check the envelope text too

Form: light

Rules:
- In `src/agent/antigravity/stream.ts`, the `unusable` predicate is also true when `inventedTurns(structured_output.text)` is true. This applies only when `structured_output` is an object whose `text` is a string. Reuse `inventedTurns` unchanged, with the same pattern: line start, `[user]`, `[assistant]`, `[tool call …]`, `[tool result …]`.
- Everything else stays as plan 005 set it:
  - one retry, on `ANTIGRAVITY_FALLBACK_MODEL` with the full replay;
  - the chat's link is dropped first;
  - effort mapping as before;
  - `message.model` is set to the fallback;
  - a second unusable run ends with `ANTIGRAVITY_NO_ANSWER`.
- Update the comment above `unusable` to name the third reason: a tool call or turn written into the envelope's text.
- Docs: in `docs/antigravity.md`, "How the integration works", add one sentence. An unusable run is retried once on Claude Sonnet 5.5. A run is unusable when it has no structured result, or when its prose or its envelope text writes transcript lines such as `[tool call …]`.

Tests: a new `tests/antigravity-envelope-text.test.ts`, using new helpers only (a fake `RunAntigravity` written in the file).
- Written call, then a clean retry:
  - First run: `structured_output.text` is `"Recap.\n\n[tool call explain] {\"correctAnswer\":\"x"`, `toolCalls` is `[]`, and `response` is clean.
  - Second run: clean, with text `"Second try"`.
  - Expected: 2 runs, the second with `--model claude-sonnet-5-5`; the result text is `"Second try"` and `message.model` is `"claude-sonnet-5-5"`.
- Both runs with a written call in `text` → the turn errors with `ANTIGRAVITY_NO_ANSWER`.
- Inline text `"see [tool call quiz] here"` is not at line start → 1 run, and the text is kept.
- A valid envelope with a real `toolCalls` entry and clean text → 1 run (no regression).

## Verification

- Gates; build + install as `after_plan`.
- Hand check: none is practical, because the trigger is the model misbehaving. For the broken turn in the chat, the learner can ask the teacher to pose the check again.

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261129-163004-031-part-1, light, 1 round).
- after_plan: build + install ok 2026-11-29 (plans 031 + 032).
