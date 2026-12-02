# 035 — agy lessons resume again, and the record sends less per node

Status: **approved** 2026-11-29 (review findings integrated).

## Starting a session on this plan

1. Until this line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Rules: tests first and locked; new test files and helpers only (do not reuse existing test fixtures or helpers); existing tests keep passing unchanged, except the two named in Part 3. Each part carries its own texts and rules. Gates: `npm run typecheck`, `npm run lint`, `npm test`. Runs after plan 034; re-locate by symbol name.

## What this fixes

After plan 034, the SpeechSignalProcessing lesson (Gemini 4 Hydrogen via agy) still compacts every 2–3 answers: at 21:22 and 21:34 on 2026-11-29. Each full replay carries about 120 KB that compaction cannot remove, under the 160 KB trigger (`AGY_COMPACT_AT_BYTES`):

| Part | KB |
|---|---|
| Teaching instructions | ~47 |
| Tool schema reserve | 24 |
| Lesson record | 23.9, of which "The learner, per node" is 14.8 |
| Compaction summary | 11–14 |
| Course notes (current unit's methods 8.6, reference 3.1) | ~12 |

That leaves about 36 KB for the verbatim lesson. The kept tail takes half of it, and each answer with its side questions adds 5–8 KB.

Plan 022 meant resumed agy turns to compact by the model window instead, because a resumed request sends only the new messages. Three things stop that:

1. **Side questions overwrite the lesson's resume link.** `src/agent/side-chat.ts` passes the chat id as `sessionId` for every provider except Claude Code. `createAntigravityStream` gives any run with a free chat id the chat's workspace and writes its link (`writeLink`). Observed on 2026-11-29: a side question at 21:38 wrote a link with `messageCount: 1`. The lesson turn at 21:40 then started a new agy conversation (new `conversationId`) with a full replay.
2. **The gate does not judge the same messages as the stream.** The gate already builds its prompt and tools with `buildConversationAgent` (`antigravityGateShape` in `src/server/chat-handler.ts`). Its messages differ, though:
   - The turn gate's `projectMessages` returns the saved messages unchanged whenever no side-chat updates are due (`if (!updates.length) return current.messages;`). That drops the turn's new input, the retry omissions (`retryDrops`, `retryableReply`) and the notes due this turn.
   - `agyResumableLink` (`src/agent/antigravity/link.ts`) checks only that the message at `sent` is the assistant's reply. The stream also requires a message after it (`sent + 1 < conversation.length` in `src/agent/antigravity/stream.ts`).
3. **A resumable compaction keeps a token-sized tail.** `antigravityKeptTail` returns `undefined` while resumable, so the compaction keeps the usual token tail (about 84 KB). A compaction always ends the link (the prefix changes), so the next turn is a full replay of about 120 + 84 KB. That passes the trigger at once and compacts again.

With resume working, the app's copy of the lesson can grow past agy's 192 KB full-replay cap (`AGY_MAX_INPUT_BYTES`). The one place that still needs a full replay inside a turn is the Sonnet retry after an unusable Gemini run (plans 005/031). That happens in about 1.5% of turns (4 of 275 Gemini answers in the three agy chats).

## Owner decisions (2026-11-29)

1. Make the resume-based limit work. On agy, a side question passes no session id. It runs in a temporary folder that is removed after the run, and it writes no link.
2. When the Sonnet retry's full replay is over 192 KB, only that retry's request leaves out the oldest verbatim messages until it fits. Nothing is written to the record. The next turn's gate compacts by the 160 KB rule as usual. This replaces the earlier "compact, then retry in the same turn": a compaction cannot start while a turn runs.
3. In the lesson record as sent, nodes outside the record's current unit keep their title and their open points only. The saved record keeps the full text. A later unit or recap cut renders the new current unit in full.
4. Course method notes stay unit-wide (no change).

Calls made by Claude, accepted with the plan:
- On agy, a compaction's kept tail is always sized in bytes, even while the lesson is resumable. A compaction ends the link, so the next turn is always a full replay. This supersedes two plan 022 test expectations (Part 3).
- A trimmed Sonnet retry adds no note about the omitted messages; the lesson record and the summary stay in it. It writes no link, because agy's conversation would hold less than the fingerprint claims.
- A retry that does not fit even when trimmed keeps today's error (`antigravityTooLargeMessage`).
- `retry-reply` turns keep using the byte rule at the gate (unknown tools, as today).

## Part 1 — Side questions on agy never take the lesson's workspace

Form: light

Rules:
- In `src/agent/side-chat.ts`, a side question on the agy provider (`ANTIGRAVITY_PROVIDER`) passes no `sessionId`. `createAntigravityStream` then runs it in a temporary folder (removed after the run) and writes no link. Other providers keep today's rule: the chat id as `sessionId`, none for Claude Code.
- The lesson's link (`<DATA_ROOT>/agy/<chatId>/link.json`) is never read, written or deleted by a side question.
- No other caller changes.

Tests: a new `tests/agy-side-question-link.test.ts`, using new helpers only.
- A side question on agy runs with no `sessionId`; the chat's stored link is unchanged afterwards (same `conversationId`, `fingerprint`, `messageCount`), and no `<DATA_ROOT>/agy/<id>/` folder is created for it.
- A side question on another non-Claude-Code provider still passes the chat id as `sessionId`.

## Part 2 — The lesson record sends open points only for nodes outside the current unit

Form: full

Rules:
- At replay (`toLlmMessages` in `src/core/native-messages.ts`) and in the agy byte budget (`antigravityKeptTail` in `src/server/compaction.ts`), the lesson record's `## The learner, per node` section is condensed together with the `## Plan` section (`condenseLessonRecordPlan` in `src/core/lesson-record.ts`, or a function both call).
- The record's current unit is read from the record text itself:
  - The label is the value of the `Current unit:` line in `## Current position`. It must be a non-empty `Unit N · …` label. Plans without units write an empty `Current unit: `; then the section stays unchanged.
  - The unit's heading in `## Plan` is the line that starts with `<label> (`, whatever its state. A recap cut marks its current unit `(finished)` (`recordFacts` lets `finishedUnitIds` win), so the state word must not be matched. An optional ` — source: …` follows.
  - The unit's nodes are the `- [status] Title (id)` lines after that heading, up to the next `Unit ` heading or section. The id is the last parenthesized group at the end of the line (`/ \(([^()]+)\)$/`, as in `renderLessonRecord`), so titles with parentheses, such as `Short-Time Fourier Transform (STFT) (stft)`, parse correctly.
- Entry ids in `### …` headings use the same trailing-group rule. An entry whose id is in the current unit stays unchanged.
- Each other entry keeps its `### …` heading and its open points: the `Open points:` line and every line after it in that entry. Everything before `Open points:` is dropped, including continuation lines of a multi-line `Learned:` or `Errors corrected:`. An entry with no `Open points:` line keeps its heading only. A heading without a title (`### (id)`) counts as outside the unit.
- When the label or its unit heading is not found, the section stays unchanged.
- The function stays idempotent, and records already stored need no rewrite.
- The saved record, its `details.judgment` and `renderLessonRecord` do not change. The next unit or recap cut renders from the judgment, so the new current unit shows in full.
- Docs:
  - `docs/architecture.md`, `### Units, the lesson record and unit cuts`, step 3 (Record): add one sentence, as sent, nodes outside the current unit keep only their open points.
  - `docs/compaction-accounting.md`, the paragraph on `condenseLessonRecordPlan` ("The lesson record's '## Plan' section is condensed"): say it also condenses `## The learner, per node`.

Tests: a new `tests/record-per-node-focus.test.ts`, using new helpers only.
- A record with units u1 (a, b) and u2 (c), current unit 2. Node c stays full. Node a has all three fields → heading + `Open points:` line. Node b has no open points → heading only.
- The current unit's heading reads `(finished)` (recap cut) → still found; c stays full.
- A title with parentheses (`Short-Time Fourier Transform (STFT) (stft)`) in the current unit → kept full.
- A multi-line `Learned:` before `Open points:` → its continuation lines are dropped too. A multi-line `Open points:` → kept whole.
- A `### (x)` entry outside the plan → open points only.
- No `Current unit:` line, and an empty `Current unit: ` → unchanged.
- Condensing twice equals condensing once.
- A fixture shaped like the real record (28 nodes, 5 in the current unit) → the section shrinks to at most half.

## Part 3 — The gate judges the same messages as the stream, and keeps a byte tail

Form: full

Rules:
- For a lesson turn on agy, the compaction gate's resumable verdict equals the stream's.
  - The gate's prompt and tools come from `buildConversationAgent` (`antigravityGateShape`, as today). Its options must give the same system prompt and tools as the turn's own `agentOpts`; a test proves it.
  - The turn gate's `projectMessages` (`src/server/chat-handler.ts`) always projects the turn as the stream will see it: saved messages, plus the turn's new input (`next`), plus side-chat updates when due, minus the retry omissions (`retryDrops` for `retry`). Remove the early `return current.messages` taken when no side updates are due. Keep the existing early returns for a still-unresolved question and for input errors.
  - At the turn gate, resumable also requires a message after the stored reply (`sent + 1 < conversation.length`), as in the stream. At the post-turn kick (`backgroundCompactionDeps`, before the next input exists), a link whose message at `sent` is the reply counts as resumable, as today.
- While resumable, the turn gate and the post-turn kick both compact by `effectiveThresholdTokens` (the model window), as plan 022 Part 4 specified.
- Not resumable → the existing 160 KB byte rule, unchanged. This covers:
  - a model change, including a link written by a Sonnet retry (`model: "claude-sonnet-5-5"`) on a Gemini lesson;
  - an edited or retried message;
  - a changed system prompt or tools;
  - no link (none yet, or deleted before a failed retry).
- Unknown tools at the gate (an injected `buildAgent`, plugins not ready, a `retry-reply` turn) → byte rule, as today.
- On agy, `antigravityKeptTail` always returns the byte budget (`agyKeepRecentBytes`, with the record and notes as fixed bytes), also while resumable. The compaction that ends a resumable stretch must leave the next full replay under the trigger with room for turns (today's `noGain` rule applies as before).
- Superseded expectations (test wrong by this plan): `tests/agy-resume-trigger.test.ts` "returns undefined keptTail for a resumable chat and uses the model window token tail at compaction", and the resumable `keptTail` assertion in `tests/agy-chat-handler-resume.test.ts` ("resumable chat must use token tail"). They change to expect the byte budget; their trigger expectations stay.
- Docs:
  - `docs/architecture.md`, `### Units, the lesson record and unit cuts`, step 5 ("Antigravity trigger"): the gate judges the turn's exact messages, prompt and tools; side questions on agy never touch the lesson's link; the kept tail is always byte-sized on agy. Also renumber the second step `5.` ("Conversion") to `6.`.
  - `docs/compaction-accounting.md`, the Antigravity kept-tail paragraph: the byte budget also applies while resumable.

Tests: a new `tests/agy-gate-agrees.test.ts`, using new helpers only.
- Test setup: `scripts/run-tests.mjs` sets `NODE_ENV=test`, which makes `ensureCompacted` a no-op without an injected summarizer and skips `kickCompaction`. Passing `buildAgent` forces the unknown-tools byte rule. So the test drives the real agy stream through `LH_AGY_BINARY` with a fake binary, leaves `buildAgent` out, and sets `NODE_ENV` to `development` for its duration with `graph: { enabled: false }`, as `tests/break-compaction.test.ts` does.
- A lesson turn runs through the real chat handler with a fake agy run that records whether it resumed. Over several turns, the gate's verdict before each turn equals the stream's (resume or full replay).
- Cases:
  - plain turns;
  - a turn whose answer ends with a question that the learner answers (`explain` toolResult);
  - a turn with side-chat updates (`side-question` customs) recorded between turns;
  - a turn with a delivered job brief (`subagent-steer`);
  - a `retry` turn (its omissions applied: full replay, byte rule at the gate).
- With no side updates due, the gate's projection includes the turn's new input.
- A resumable chat at 170 KB / 45k tokens does not compact at the gate or at the post-turn kick; at about 115k tokens it does, and the kept tail fits the byte budget: the next full replay is under 160 KB.
- The same chat with a changed model, a Sonnet-written link, or no link compacts by the byte rule before the turn.

## Part 4 — A Sonnet retry too large to send leaves out the oldest messages

Form: full

Rules:
- In `createAntigravityStream`, when a run is unusable and the full replay for the Sonnet retry (`buildAntigravityPrompt`) exceeds `AGY_MAX_INPUT_BYTES`, the retry is sent with a trimmed conversation instead of failing:
  - Kept always: the system prompt and tools; the leading context, meaning every message before the first assistant message of the replayed conversation (lesson record, compaction summary, course notes); and the newest messages.
  - Left out: the oldest messages after the leading context, one exchange at a time, until the prompt fits. An assistant message's tool calls leave together with their tool results. The kept part never starts with a tool result.
  - No note about the omission is added.
- If it still does not fit with every droppable message left out, the turn ends with today's `antigravityTooLargeMessage(bytes)`.
- A trimmed retry writes no link (the link stays deleted, as plan 005 deletes it before the retry). An untrimmed retry keeps today's behaviour.
- Nothing is written to the record. `message.model` is `"claude-sonnet-5-5"`, effort mapping as plan 005. A second unusable run ends with `ANTIGRAVITY_NO_ANSWER`, as today.
- The next turn's gate sees no Gemini link, so it compacts by the 160 KB rule (Part 3).
- No other path changes: no compaction inside a turn, and no change to the turn handler.
- Docs: `docs/antigravity.md`, "How the integration works", extend the retry sentence: a retry whose full replay is over 192 KB leaves out the oldest messages and writes no link. `docs/architecture.md` step 5: one sentence on the same.

Tests: a new `tests/agy-retry-trimmed.test.ts`, using new helpers only (a fake `RunAntigravity` written in the file).
- An unusable Gemini run whose full replay is over 192 KB → one Sonnet run whose prompt is at most 192 KB. It holds the lesson record, the summary and the newest messages, and lacks the oldest exchange. Result: the answer text, `message.model` = `claude-sonnet-5-5`, and no link file.
- A dropped assistant tool call takes its tool results with it; the kept part does not start with a tool result.
- The same with a replay under the cap → the untrimmed retry and a link, as today.
- A replay that cannot fit even fully trimmed → `antigravityTooLargeMessage`.
- The Sonnet run is unusable too → `ANTIGRAVITY_NO_ANSWER`.

## Verification

- Gates; build + install as `after_plan` (the app must be closed).
- Hand check: keep teaching SpeechSignalProcessing on agy, side questions included.
  - `<DATA_ROOT>/agy/chat_mvvbllhn_781793fa/link.json` keeps its `conversationId` from turn to turn, and its `messageCount` grows.
  - Compaction markers come far apart, with `tokensBefore` near 110k instead of 34k.

## Review findings (agy, 2026-11-29) and how they were integrated

1. Mid-turn compaction is blocked (`compactPass` and `canStart` return while a turn runs) → Part 4 redesigned by the owner: trimmed retry, no compaction inside a turn.
2. Mid-turn stream lifecycle, persist count, `send_to_user` and double fallback → no longer apply: the turn handler and the agent are untouched, and the retry stays inside the stream's single fallback. The "still too large" case keeps today's `antigravityTooLargeMessage` (Calls).
3. The gate's mismatch lies in `projectMessages` and the `sent + 1` check, not in `buildConversationAgent` → Part 3 rules rewritten; `retry-reply` stays on the byte rule.
4. Parsing traps (recap cut's `(finished)`, empty `Current unit:`, parentheses in titles, multi-line fields) → Part 2 rules and tests.
5. `NODE_ENV=test` disables compaction in `handleChatInput` → Part 3 test setup.
- Notes: side questions use a removed temporary folder (Part 1 wording); a Sonnet-written link is named in Part 3; doc targets corrected (step 5 sits under "Units, the lesson record and unit cuts"; duplicate `5.`; `docs/compaction-accounting.md`).
- Out of scope, open: other non-lesson runs (`runSubagent`, `book-route`, `plugin-inference`, …) pass a random UUID as `sessionId`, and each one leaves a permanent `<DATA_ROOT>/agy/<uuid>/` folder (about 135 folders on 2026-11-29).

## Status per part

- Part 1: **green** 2026-11-29 (build-review/20261129-220804-035-part-1, light, 1 round).
- Part 2: **green** 2026-11-29 (build-review/20261129-221135-035-part-2, 1 round). Rulings: the unit scan stops at the next `Unit` heading (code wrong, fixed); the byte-budget test's fixed bytes 8 → 10 KB (test wrong).
- Part 3: **green** 2026-11-30 (build-review/20261130-081835-035-part-3, resumed with `ladder run` from the stopped run, 3 rounds + ruling). Ruling: the locked lines of `tests/agy-gate-agrees.test.ts` changed in round 3 are kept (`NODE_ENV` set via a typed cast; the no-side-updates history below 160 KB so the test can fail).
- Part 4: **green** 2026-11-30 (build-review/20261130-084308-035-part-4, 3 rounds). Ruling: an omitted exchange takes all non-assistant messages up to the next assistant message (code wrong, fixed).
- after_plan: build + install ok 2026-11-30 (install rerun after the app was closed).
