# 037 — Linear transcript reads per update

Status: **done** 2026-12-01. Part 1 green (build-review/20261201-091051-037-part-1, full, 2 rounds), Part 2 green (build-review/20261201-094709-037-part-2, full, 5 rounds + ruling), Part 3 green (build-review/20261201-101705-037-part-3, full, 1 round). Installed 2026-12-01 10:48. Measured on the build: turn page script 21.4 → 4.47 s, idle 1.07 → 0.08 s.

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Parts run in order 1 → 2 → 3; re-locate code by symbol name.

## What this fixes

The laptop runs hot while a lesson answer streams. Measured 2026-12-01 on the owner's real SpeechSignalProcessing chat (6.7 MB, 1,794 messages, 547 tool calls, 21 break suggestions) by running the installed server on a copy of the data, with a fake model endpoint, and profiling Chrome while it answered the open dock question:

- one ~15 s streamed answer: **21.4 s** of page script in a 40 s window (one core pegged); idle: 1.1 s per 32 s;
- the hot code runs on every streamed delta, in the `Chat` render and in `SessionModel.getState()`, and is quadratic in chat length:
  1. `activeProblemCallOf` (`src/core/native-messages.ts`), ~58 % of page script time. For every tool call from the end it calls `practiceProblemForCall`, which runs `messages.find` and then `pluginProblemForCall`'s `messages.findIndex`. That is O(tool calls × messages), ~12 ms per call, and `components/chat.tsx` calls `activeProblemOf` / `activeProblemOccurrenceOf` 3+ times per render.
  2. The learning clock (`src/core/breaks.ts`), ~30 %. `causeAt` passes `messages.slice(0, i)` for every tool result to `nativeInputCause`, which then scans that prefix (`history.flatMap`). This is O(n²), and `chat.tsx` runs `learningClock` twice per render (`learningMinutesNow` and `breakAway`).
  3. `projectView` → `breakPartData` (`src/core/view.ts`), ~25 %. For each ok `suggest_break` result it replays `breakState` (including the O(n²) clock) over a prefix: ~160 ms per projection for this chat.

Outcome: each of these becomes one linear pass, cached per immutable message array with the existing `ImmutableReadCache` (`src/core/immutable-data.ts`, already used by `pluginQuestionCallsOf`). **No behaviour changes**: every new function is pinned by a differential test against the current public function on the same input.

Out of scope (owner decision 2026-12-01): server-side record caching (`getChat` / `listChats` parse whole files) and throttling streamed renders.

## Part 1 — Active problem in one pass
Form: full

**Goal.** `activeProblemCallOf` is linear in the transcript and computed once per immutable message array, with results identical to today's.

**Rules.** Tests first and locked. New test file only. Existing tests keep passing unchanged. Do not change the signatures or results of `activeProblemOf`, `activeProblemOccurrenceOf`, `practiceProblemForCall` or `pluginProblemForCall`.

**Changes**
- `src/core/native-messages.ts`
  - Replace the body of the private `activeProblemCallOf(messages)` with a read through a new module-level `const activeProblemHistory = new ImmutableReadCache<ActiveProblemCall | null>()` (`ActiveProblemCall` = the current inline return type, named): `activeProblemHistory.read(messages, undefined, () => scanActiveProblem(messages))`.
  - New private `scanActiveProblem(messages)`: the same newest-first walk and the same rules as today (a `problem-dismissed` marker → null; a clean `conclude` → null; an errored/dangling conclude → keep scanning; the first clean call that resolves to a problem wins). Resolve each call **without** `practiceProblemForCall`'s and `pluginProblemForCall`'s whole-transcript searches. Build once a `Map<messageId, index>` of the **first** assistant message with each id (today's `find` / `findIndex` pick the first, so a duplicate id must resolve against the first one). Then for a call whose name is `PRACTICE_PROBLEM_TOOL`, the result is `{ input: call.arguments }`. Otherwise scan forward from that first index to the next assistant message for the matching clean `toolResult` and read `readPluginProblemSnapshot(details.pluginProblem)`, exactly as `pluginProblemForCall` does. A call whose occurrence does not match the content at the first index (id, name, `contentIndex`) resolves to null, as today. Check `cleanCallIds.has(block.id)` before resolving (pure reorder, same result).
- `components/chat.tsx`: no change needed. The repeated calls now hit the cache (`nativeMessages` and `canonicalMessages` are immutable arrays from `SessionModel`).

**Tests** (new `tests/active-problem-linear.test.ts`)
- Oracle, written in the test file: the pre-change algorithm, implemented with the still-exported `practiceProblemForCall` and a local clean-id set (≈15 lines, a copy of today's loop).
- Differential cases: for each transcript below, `activeProblemOf(t)` and `activeProblemOccurrenceOf(t)` deep-equal the oracle's: no tool calls; a teaching transcript of quiz/ask calls only (→ null); a clean `problem` pose; a pose then a clean `conclude` (→ null); a pose then an errored `conclude` (→ the pose); a pose then `problem-dismissed` (→ null); an errored pose (→ null); a dangling pose with no result (→ null); a plugin problem (clean result with `details.pluginProblem`); a plugin problem whose result is errored; two poses in one assistant message (the later clean one wins); an older clean pose, then a newer errored pose (→ the older one); a duplicate assistant message id where the later copy holds the pose (→ same as the oracle).
- Caching: through `copyImmutableData(t)`, two calls return the same object (`===`); a plain (non-owned) array still returns the correct result.
- Scale budget: a synthetic transcript of 20,000 messages with 6,000 quiz tool calls and results and no problem. `activeProblemOf` on a plain array returns null in under 250 ms (today's algorithm takes over a second at this size).

## Part 2 — Input causes in one pass; one clock per render
Form: full

**Goal.** The learning clock and `breakState` classify every message's input cause in one linear pass, and the chat view computes the clock once per render.

**Rules.** Tests first and locked. New test file only. Existing tests keep passing unchanged. `nativeInputCause` keeps its signature and results.

**Changes**
- `src/core/native-messages.ts`: new export `inputCausesOf(messages: readonly LhMessage[]): readonly NativeInputCause[]`, cached through a new `ImmutableReadCache`. Contract: `inputCausesOf(m)[i] === nativeInputCause(m[i], m[i].role === "toolResult" ? m.slice(0, i) : m)` for every `i`. One forward pass:
  - non-toolResult messages: `nativeInputCause(m[i], m)` (history unused);
  - the question-answer branch (the `history.flatMap(...)` count of earlier assistant tool calls with that id): answer from a running `Map<toolCallId, { count, name }>` of tool calls seen so far;
  - the plugin-answer branch (`readPluginQuestionAnswer(details)` non-null) and the question-recovery branch (`isError` with `details.questionRecovery === true`): call `nativeInputCause(m[i], m.slice(0, i))` as today. These stay per-message prefix calls (owner decision 2026-12-01: accepted, the owner's real chats contain none).
- `src/core/breaks.ts`
  - Remove `causeAt`. `replayClock` takes `causes: readonly NativeInputCause[]` as a new parameter and reads `causes[i]`.
  - `learnerActivityTimes`, `learningClock` and `breakState` each call `inputCausesOf(messages)` **once** and pass the array on. `breakState`'s visit reads `causes[v.index!]` where it called `causeAt(messages, v.index!)`.
- `components/chat.tsx` (the learning-clock block, plan 002 part 9): replace the two `useMemo`s that each call `learningClock(...)` with one `useMemo` returning the `LearningClock` (or `undefined` before mount), with the same deps minus `kind`. Derive `learningMinutesNow = clock ? learningMinutes(clock) : undefined` and `breakAway = clock !== undefined && kind !== "practice" && clock.awayMs !== null`.

**Tests** (new `tests/input-causes-linear.test.ts`)
- Differential: for each transcript, `inputCausesOf(t)` equals `t.map((m, i) => nativeInputCause(m, m.role === "toolResult" ? t.slice(0, i) : t))`. Transcripts: user/assistant/custom markers of every listed customType plus one unknown customType; a clean quiz answer (→ learner); an answer whose call id appears in two earlier assistant messages (→ unrecognizable); an answer whose call name differs from `toolName` (→ unrecognizable); an answer that comes **before** its call (→ unrecognizable); a dismissed answer (→ neutral); an errored question result without `questionRecovery` (→ neutral); a question-recovery result after a malformed call (→ learner) and without one (→ unrecognizable); a plugin-question answer to a posed plugin question; a plugin-question cancellation (→ neutral); an answer with malformed details (→ unrecognizable).
- Clock unchanged: for those transcripts plus side chats, `learningClock`, `learnerActivityTimes` and `breakState` (default timings, enabled, a fixed `now`) give the same results as on a fresh non-owned copy of the transcript (structural copy, so the cache cannot help).
- Caching: through `copyImmutableData(t)`, two calls return the same array (`===`).
- Scale budget: 20,000 messages with 6,000 answered quizzes; `learningClock` on a plain array finishes in under 250 ms.

## Part 3 — Break dividers from one replay
Form: full

**Goal.** `projectView` reads every break divider's state from a single replay instead of one `breakState` replay per suggestion.

**Rules.** Tests first and locked. New test file only. Existing tests keep passing unchanged. `breakState`'s signature and results do not change.

**Changes**
- `src/core/breaks.ts`: new export `breakSuggestionStates(messages: readonly LhMessage[]): ReadonlyMap<number, BreakSuggestion>`, cached through a new `ImmutableReadCache`. Key: the index of each ok `suggest_break` result (`toolResult`, `toolName === "suggest_break"`, not `isError`, `details.ok !== false`). Value: what `breakState(messages.slice(0, end), undefined, breakTimings(BREAK_DEFAULTS), true, 0).latest` returns today, where `end` is the index of the next ok `suggest_break` result, or `messages.length` if there is none. A missing (null) `latest` has no entry. Implement it as **one** replay of `breakState`'s fold with those arguments, recording `latest` after the message at `end - 1` for each key. Extract the fold into a private function with an optional per-message hook, which `breakState` also uses. This is exact because, with no side chats and `now = 0`, the fold's end-of-replay reset never fires and each step reads only earlier messages.
- `src/core/view.ts` `breakPartData`: take `s` from `breakSuggestionStates(messages).get(index) ?? null` instead of the `breakState(messages.slice(0, end), …)` call; drop the `end` search. Everything after `if (!s) return null;` is unchanged.

**Tests** (new `tests/break-divider-states.test.ts`)
- Differential: for each transcript, every key/value of `breakSuggestionStates(t)` deep-equals the `breakState(t.slice(0, end), undefined, breakTimings(BREAK_DEFAULTS), true, 0).latest` oracle, and there is a key for exactly the ok results whose oracle is non-null. Transcripts: no suggestion; one pending suggestion; taken (with `lengthMinutes`), then ended (with `breakMs`); skipped by a later learner action; skipped by a `break-skipped` marker; a refused (`details.ok === false`) and an errored suggestion between two ok ones; a one-more-question offer; a window-requested offer, then a re-offer after a skip; a `break-ended` reset; a long away gap (over `resetMs`) between two suggestions.
- `projectView` unchanged: for the same transcripts, `projectView(t)` deep-equals `projectView` of a structural non-owned copy, and the `data-break` parts carry the oracle-derived `state` / `takenAt` / `lengthMinutes` / `breakMs` / `oneMoreQuestion`.
- Scale budget: 20,000 messages with 6,000 answered quizzes and 40 ok suggestions; `projectView` on a plain array finishes in under 500 ms.

**Measurement (after install, by Claude; not a ladder gate).** Re-run the 2026-12-01 loop: the installed standalone server on a copy of the data dir, all model roles routed to a keyless fake OpenAI-compatible endpoint, and Chrome (puppeteer-core) answering the open dock question while CDP profiles the page. Report page script seconds for the turn window against the 21.4 s baseline, and the idle window against 1.1 s.

**Hand check (installed app).** Open the SpeechSignalProcessing lesson and answer a question. The answer streams smoothly, the learning time under the composer still counts, and the break dividers in the transcript still read Taken / Skipped / Ended as before. Activity Monitor shows the LearnHarness renderer well below one full core while the answer streams.
