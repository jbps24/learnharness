# 054 — Side questions on agy fit the size cap, and agy token usage is read

Status: **done** 2026-12-08, both parts green (full; runs 20261208-145001-054-part-1 and 20261208-151405-054-part-2). Built and installed the same day.

## Starting a session on this plan

1. Until the status line says **approved**, do not run any part.
2. Run each part through the ladder (`execute-plan` skill) in the form written under its heading. Build and install follow as the ladder's `after_plan` stage.
3. Tests first and locked. Existing tests keep passing unchanged, except those named in Part 2. Gates: `npm run typecheck`, `npm run lint`, `npm test`.

## What this fixes

On 2026-12-08 a fresh side question in the Regelungssysteme lesson (Gemini 4 Hydrogen via agy) was refused: "This side conversation is too large for the Antigravity CLI (200 KB, limit 187 KB). Start a new side chat or choose another model."

Rebuilt from a copy of the chat, the request is 204,433 bytes, and 195,907 of them are the lesson document. `sideChatLessonDocument` sends all visible lesson text since the newest cut (message 974 of 1295). A new side chat carries the same text, so the advice in the error does not help.

The lesson itself keeps working because it resumes its agy conversation and sends only new messages. While it is resumable, the 160 KB byte rule is off by design (plans 022 and 035) and only the token limit counts. A full replay of this lesson would be about 418 KB plus instructions. Side questions never resume (plan 035), so they reach the cap first.

The token limit also works with a wrong number. Every agy answer since plan 019 has saved 0 tokens:

- agy reports usage nested, as `{"event":"step_update","step_update":{…,"usage":{…}}}`. `src/agent/antigravity/stream.ts` reads `e.usage`, which does not exist. The test fixtures use the same wrong shape.
- With 0 saved, the gate falls back to characters / 4. That gave 112,652 tokens for this lesson. At the rate noted in `src/server/compaction.ts` (192,000 bytes ≈ 71k tokens), the real size is nearer 155k.

## Owner decisions (2026-12-08)

1. Two parts: side questions fit the cap, and usage is read correctly.
2. No notice in the side chat when older lesson text is left out. The helper model gets a one-line note.
3. An agy answer saves the usage of its last internal model call only. Compaction, the context display and the statistics all use it. The statistics therefore show less than was really used when an answer takes several calls.

Out of scope:
- The agy token limit stays at 150,000. `catalogContextLimits` leaves Antigravity out, so the 111,616 that plan 022 planned does not apply.
- The "too large" failures of graph extraction in the log (2026-11-30 and 2026-12-01).

Calls made by Claude, accepted with the plan:
- The side chat's refusal text stays. It now appears only when the request is too large even with all removable lesson text left out, for example because the side chat itself is very long.
- Saved answers with 0 tokens are not repaired. The first answer after the update saves a real number.

## Part 1 — A side question on agy leaves out the oldest lesson text
Form: full

**Goal.** A side question on agy is answered however long the lesson is. Other providers send exactly what they send today.

**Rules**
- Applies only when the side question's model is on `ANTIGRAVITY_PROVIDER` and the request is over `AGY_MAX_INPUT_BYTES` (192,000 bytes). A request that fits is sent unchanged.
- The size is measured as today, on the real request: `antigravityRequestBytes(sideAnswerMessages(turns, engine.model), instructions)`. It includes the thread's earlier messages, the quotes and the learner's unsubmitted working.
- The lesson document is built from blocks in `src/core/side-chat.ts`. Blocks are left out whole, oldest first, and only as many as needed to fit. The remaining blocks keep their order.
- These blocks are never left out:
  - every OPEN question and the OPEN problem, including one kept from before the newest cut;
  - the segment the side chat is attached to: the blocks of all messages that `scanSideSegments` assigns to `thread.anchor.messageId`, plus the answered question or submission that closes that segment. A learner message that closes it is not part of it.
- When something is left out, the document starts with exactly one note, which replaces the existing "Earlier session history" block if there is one:

  ```
  ### Earlier session history

  Older lesson text is omitted because this request has a size limit.
  ```

- The spoiler rule stays: no answer key, committed answer or model solution of an open question or problem is ever included.
- In `ask` (`src/server/side-chat.ts`), this happens before the context-window check and the agy byte check, so both judge the request that is really sent.
- If the request is still over the cap with all removable blocks left out, `ask` refuses as today (`antigravitySideTooLargeMessage`, status 400, nothing sent or saved).
- `sideChatLessonDocument(messages)` returns the same text as before for every existing caller.
- Nothing is written to the chat record about the omission, and the UI does not change.

**Docs**
- `docs/architecture.md`, the section on side conversations: one sentence saying that on Antigravity the oldest lesson text is left out when the request is over the CLI's cap, while the attached segment and open questions stay.
- `docs/antigravity.md`, "How the integration works": the same in one sentence.

**Tests:** a new `tests/agy-side-question-fit.test.ts`, using new helpers only.
- A lesson of about 300 KB over many turns, side question on the newest segment → status 200. The request sent is at or under 192,000 bytes, holds the newest segment, starts the lesson with the note, and lacks the oldest text.
- Only as much as needed is left out: putting back the newest omitted block would exceed the cap.
- A side question on an old segment after the cut → that segment and its answered question are in the request, although newer blocks around it are left out.
- An open question early in the lesson stays, without its answer key. The same for an open practice problem, without its solution.
- A lesson with a compaction or lesson record before it → exactly one "Earlier session history" block, with the new text.
- A follow-up in the same thread, and one with quotes and unsubmitted working → still at or under the cap, with both in the request.
- Multi-byte text (umlauts, formulas) → measured in bytes, not characters.
- A lesson so long that the context-window check would refuse it untrimmed → answered.
- A thread that is itself over the cap → refused with today's text; nothing sent, nothing saved.
- The same 300 KB lesson on another provider with a large window → the full document, without the new note.
- An agy request under the cap → the full document, unchanged.

## Part 2 — agy token usage is read from the last model call
Form: full

**Goal.** An agy answer saves its real context size, so the compaction gate and the context display work with a measured number.

**What agy sends** (recorded 2026-12-08, CLI 1.5.26, one answer with two model calls, shortened):

```
{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":12860,"output_tokens":24,"thinking_tokens":22,"cache_read_tokens":0,"total_tokens":12884}}}
{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":2175,"output_tokens":74,"thinking_tokens":57,"cache_read_tokens":10811,"total_tokens":2249}}}
{"event":"step_update","step_update":{"step_index":4,"state":"DONE","step_type":"finish"}}
{"event":"result","result":{"status":"SUCCESS","usage":{"input_tokens":15035,"output_tokens":98,"thinking_tokens":79,"cache_read_tokens":10811,"total_tokens":15133}}}
```

`input_tokens` does not include `cache_read_tokens`, and `output_tokens` already includes `thinking_tokens`. Each call reads the whole context again, so adding the calls up would count the context twice.

**Rules** (`src/agent/antigravity/stream.ts`)
- Usage comes from `step_update.usage` of the last `step_update` event that has a usage object. Earlier calls are not added. `result.usage` is still not read, because it is cumulative over a resumed conversation.
- `usage.input` = `input_tokens`, with nothing subtracted. `usage.cacheRead` = `cache_read_tokens`. `usage.output` = `output_tokens`. `usage.totalTokens` = the sum of the three. The example gives 2175, 10811, 74 and 13060.
- A value that is missing, negative or not a finite number counts as 0.
- A run without any usage saves 0, as today, and the gate falls back to its estimate.
- After a Sonnet retry, the usage is the retry run's, as today.
- A usage field directly on the event (`e.usage`) is not read; agy does not send one.
- The token limit, the byte rule and the cost display (unknown) do not change.

**Docs.** `docs/antigravity.md`, "Subscription usage": one sentence saying that an answer's token count is its last internal model call, so the statistics show less than the quota used.

**Tests**
- A new `tests/agy-usage-last-call.test.ts`, using new helpers only:
  - the recorded events above → 2175 / 10811 / 74 / 13060;
  - a resumed run with a much larger cumulative `result.usage` → only the last call counts;
  - no usage, and usage with missing or invalid values → 0 for those values, and the answer still arrives;
  - a Sonnet retry → the retry run's last call;
  - an answer saved with a measured size over the token limit makes the gate's `projectedContextTokens` exceed it, although characters / 4 stays under it.
- Existing tests that pin the wrong shape or the old arithmetic (test wrong by this plan). Their fake agy output moves `usage` into `step_update`; nothing else in them changes except the numbers listed here:
  - `tests/antigravity.test.ts`: input 70 → 100, total 120 → 150; cacheRead stays 30.
  - `tests/antigravity-resume.test.ts`, "sums usage across step_update events and ignores cumulative result.usage": renamed to say the last call counts; 270 / 65 / 80 / 415 → 250 / 45 / 50 / 345.
  - Fixture shape only: `tests/antigravity-resume-edge-cases.test.ts`, `tests/antigravity-envelope-text.test.ts`, `tests/agy-side-question-link.test.ts`, `tests/agy-gate-agrees.test.ts`.

## Last stage

The ladder's `after_plan` builds and installs the app; LearnHarness Local must be closed.

Check by hand in the Regelungssysteme lesson:
- A side question on the newest answer is answered on Hydrogen.
- After the next lesson answer, the context display shows a real number. If it is over 150,000, the lesson compacts once right after that answer.
