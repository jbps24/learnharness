# Plan 057: Questions about a picture in the course PDFs

## Context

A learner (art history, "Exemplarische Studien", agy/Gemini teacher) asked "frag mich mit einem Bild, zeig mir das Bild dazu". The teacher ran `ls`, found only PDFs and no .jpg/.png, and said the tool for cutting pictures out of PDFs was not available (chat_mx1xfvm7_425ad237.json, message 101).

The tool exists in every release since v0.8.0: `visual` with `pdf: { path, page }` has the Figure agent crop a figure from a PDF page (this is what cuts out Bode diagrams in Regelungssysteme). But the tool description, the teacher guidance ([src/agent/prompts/teacher/55-images.md](src/agent/prompts/teacher/55-images.md)) and the maker prompt all describe it only as **annotating** a figure. Nothing tells the teacher it can show a picture unmarked as the basis of a question. Marks would also give the answer away for "Which object / which camera position is this?".

Outcome: the teacher shows an unmarked picture cut from a course PDF and asks about it.

**Owner decisions (2026-12-11):**
- A switch on the existing `visual` tool, named `pdf.plain: true` (no new tool).
- Captions: the teacher decides each time. The brief names any text the crop must leave out because it would give the answer away. If the maker can't leave it out without cutting into the picture, the picture **is still shown**; the maker's notes say which text is visible and the teacher asks something that text doesn't answer.
- When: whenever seeing the picture matters for what is examined, and whenever the learner asks. Text-only questions stay when the picture adds nothing.
- Finding the page: guidance only. With no known page the teacher dispatches a `pdf` job asking which pages show which pictures. The PDF reader is unchanged.
- Timing: the teacher asks the question only after the picture is delivered (the delivery steer starts that turn).

## Part 1: The plain switch: the maker cuts out the picture and delivers it unmarked

Form: full

Why full: new input field, new maker mode with its own finish rules, new result field read by the delivery text.

Result: GREEN 2026-12-11 (full ladder, run build-review/20261211-110338-057-part-1, 22m). Tests in tests/visual-plain.test.ts. Open: plain mode still showed today's crop_page wording (annotate / place with <image>); fixed by `ladder run --issue` (run build-review/20261211-114709-057-part-1, GREEN).

Rules:
1. **Input.** `VisualToolInput.pdf` ([src/core/contracts/jobs.ts](src/core/contracts/jobs.ts)) gets `plain?: boolean`. `visualInputSchema.pdf` ([src/agent/tools/jobs.ts](src/agent/tools/jobs.ts)) gets `plain: Type.Optional(Type.Boolean({ description: PLAIN_DESCRIPTION }))` with the text from Part 2, rule 2. Absent or false means today's behavior.
2. **Runner.** `runVisualJob` ([src/agent/subagents/runner.ts](src/agent/subagents/runner.ts)) passes `plain: pdfInput.plain === true` into `runVisualMaker`. `VisualMakerInput` ([src/agent/subagents/visual-maker.ts](src/agent/subagents/visual-maker.ts)) gets `plain?: boolean`, used only with `pdf`.
3. **Plain maker tools.** In plain mode the maker gets exactly two tools, `crop_page` (as today) and a new `deliver`. It gets no `write_svg`, `edit_svg` or `render_svg`, so it cannot draw. `deliver({ notes })` declaration:
   - description: "Deliver your current crop to the lesson, unmarked. Call it only after you have looked at the crop and it holds the whole picture the brief names. notes: 1-2 sentences for the teacher: what the picture shows, and any text the brief asked you to leave out that is still visible."
   - parameter `notes: Type.String(...)`.
4. **Plain maker prompt.** System prompt is `PLAIN_INSTRUCTIONS` only (not INSTRUCTIONS / IMAGE_INSTRUCTIONS / PDF_INSTRUCTIONS):
   ```
   CUTTING A PICTURE OUT OF A PDF PAGE: the image you were given is one whole page of the learner's PDF.
   The teacher wants one picture from it shown to the learner as it is, with no marks: the learner will
   be asked a question about it.

   - Find the picture the brief names on the page. Then call crop_page with a box, in the page image's
     pixels, that holds the whole picture with a small margin.
   - Look at the crop that comes back. If any of the picture is cut off, or the box holds more than the
     picture, call crop_page again with a corrected box, always measured on the original page image.
   - If the brief names text to leave out (a caption, a title, a name, a date), keep it out of the box.
     If you cannot keep it out without cutting into the picture, keep the whole picture and say in your
     notes which of that text is still visible.
   - If the picture fills the page, crop the whole page.
   - When the crop is right, call deliver with your notes. Never describe the picture's answer to the
     question beyond what the brief asked for.
   - If the picture the brief names is not on this page, do not deliver: reply with a short message
     saying so and what the page shows instead.
   ```
   User prompt: "Brief for ONE picture to cut out of the learner's PDF, unmarked (from the teacher, verbatim: it is everything you know):", the brief, then `Page N of the learner's PDF follows: W×H px. Find the picture the brief names, then crop_page to it.` with the page image, as today.
5. **Plain finish.**
   - `deliver` with no successful crop so far → tool result `ERROR: nothing to deliver: call crop_page first.`
   - `deliver` in the same reply as a successful `crop_page` → tool result `ERROR: look at the crop first: it follows in the next message; call deliver after.` (that crop still becomes current as today).
   - `deliver` otherwise → the loop builds the SVG itself: `<svg xmlns="http://www.w3.org/2000/svg" width="W" height="H" viewBox="0 0 W H"><image href="${LEARNER_IMAGE_HREF}" x="0" y="0" width="W" height="H"/></svg>` with the current crop's W×H (it must pass `annotationPlacementProblem`), and returns `finish(svg, notes, crop)` with `image.plain: true`.
   - A reply with no tool calls → `FAILED: <the reply text, or "the maker delivered no picture">`; nothing is shown.
   - Iteration limit → `FAILED: iteration limit (N) reached without a delivered picture.`
   - Unknown tool → `ERROR: unknown tool "x". Use crop_page or deliver.`
6. **Result.** `VisualResult.image` gets `plain?: true` (doc comment: an unmarked picture cut from a PDF page for a question). Snapshot saving, the figure card, figures at dispatch and the invert switch work unchanged (an `image` result already hides the invert switch).
7. **Delivery text.** `steerText` ([src/core/contracts/jobs.ts](src/core/contracts/jobs.ts)), success case, when `image.plain` is set:
   `The picture from page ${page} of "${path}" is cut out and shown in the lesson, unmarked. Maker notes: ${notes ?? "(none)"}.\nAsk your question about it now. Refer to it as the picture above and never put the answer in the question. If the notes say text you wanted left out is visible, ask something that text does not answer.`
   Failure text unchanged.

Files: the four named above, plus tests.

Tests (new files and helpers only):
- Plain mode offers only `crop_page` and `deliver`; the system prompt is PLAIN_INSTRUCTIONS.
- crop → look → deliver returns the built SVG (passes `annotationPlacementProblem`), the crop snapshot, `image.plain === true`, page and crop.
- deliver before any crop, and deliver in the same reply as a crop, each return their error and deliver nothing.
- Reply with no tool calls → FAILED with the reply text; iteration limit → FAILED.
- Without `plain` the PDF annotation path behaves exactly as before (existing tests stay green).
- `steerText` for a plain result contains the page, path, notes and "Ask your question about it now".
- Runner passes `plain` through from the job input.

## Part 2: The teacher knows when and how to ask about a picture

Form: full

Why full: model-facing context.

Result: GREEN 2026-12-11 (full ladder, run build-review/20261211-112528-057-part-2, 21m). Tests in tests/visual-plain-prompt.test.ts; docs/architecture.md updated. after_plan install ok.

Rules (texts are final; copy them exactly):
1. **`VISUAL_DESCRIPTION`** ([src/agent/tools/jobs.ts](src/agent/tools/jobs.ts)): after the sentence ending "…so the maker can find it. " insert:
   "Add `plain: true` to `pdf` to show the picture as it is, with no marks, as the basis of a question about it; the brief then names the picture and any text near it (a caption, a title) the crop must leave out because it would give the answer away. "
2. **`PLAIN_DESCRIPTION`** (the `pdf.plain` field): "Show the picture unmarked, cut out of the page, for a question about the picture itself. The brief names the picture and any text the crop must leave out."
   The `pdf` object's description becomes: "A figure on one page of the learner's PDF (lecture slides, a textbook chapter): the maker crops it from that page and draws on the crop, or with plain shows the crop unmarked. Never together with image."
3. **[55-images.md](src/agent/prompts/teacher/55-images.md)**: append this section at the end:
   ```
   ### Questions about a picture in the PDFs

   When the course works from pictures (artworks, objects, buildings, camera shots, plots or circuits to read) and recognising or reading the picture is part of what is examined, ask about the picture itself, not about a description of it. Do it whenever seeing the picture matters, and whenever the learner asks for questions with pictures. Keep a question text-only when the picture adds nothing. Course PDFs hold their pictures inside them: there being no image files in the folder does not mean there are no pictures.

   1. **Find the page.** Use a page you already have, from the learner or from a `pdf` brief's page citations. If you have none, dispatch a `pdf` job asking which pages show which pictures, and continue when its brief arrives.
   2. **Cut the picture out.** Dispatch `visual` with `pdf: { path, page, plain: true }`. The maker crops the picture and shows it with no marks. Open the `brief` by naming the picture so the maker can tell it from everything else on the page. If text near it would give the answer away (a caption with the artist, title, place or date), say exactly which text the crop must leave out; otherwise say nothing about text.
   3. **Ask once it is there.** Don't ask the question in the turn you dispatch it: say in one line that the picture is coming and keep teaching, or end the turn. When the picture is delivered, ask the question, refer to it as the picture above, and never put the answer in the question text. If the maker's notes say text you wanted left out is still visible, ask something that text does not answer.
   4. If the maker reports that the picture is not on that page, nothing was shown: find the right page and try again, or ask without the picture.
   ```

Files: [src/agent/tools/jobs.ts](src/agent/tools/jobs.ts), [src/agent/prompts/teacher/55-images.md](src/agent/prompts/teacher/55-images.md), plus tests.

Tests: the teacher's assembled system prompt contains the new section; the `visual` tool's description and `pdf.plain` schema description contain the texts above.

Docs: if a user-facing doc describes `visual` / PDF figures (check `docs/`), add one line about plain pictures for questions, in this part.

## After the plan

Commit each part, then the ladder's `after_plan` builds and installs LearnHarness Local.

## Verification

- Ladder gates (typecheck, lint, tests, mutants) per part.
- Manual, in the installed app: a chat with an art history PDF (e.g. the friend's 0_MITSCHRIFT.pdf in ~/Downloads); ask "frag mich mit einem Bild". Expect a `visual` dispatch with `plain: true`, a cut-out picture at its dispatch card with no marks, and the question asked in the next teacher turn. Repeat once with a Claude teacher and once with the agy (Gemini) teacher.
