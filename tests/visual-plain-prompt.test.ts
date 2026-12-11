import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-visual-plain-prompt-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { jobTools, visualInputSchema } = await import("../src/agent/tools/jobs.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const EXPECTED_VISUAL_INSERT =
	"so the maker can find it. " +
	"Add `plain: true` to `pdf` to show the picture as it is, with no marks, as the basis of a question about it; " +
	"the brief then names the picture and any text near it (a caption, a title) the crop must leave out because it would give the answer away. ";

const EXPECTED_PLAIN_DESCRIPTION =
	"Show the picture unmarked, cut out of the page, for a question about the picture itself. The brief names the picture and any text the crop must leave out.";

const EXPECTED_PDF_DESCRIPTION =
	"A figure on one page of the learner's PDF (lecture slides, a textbook chapter): the maker crops it from that page and draws on the crop, or with plain shows the crop unmarked. Never together with image.";

const EXPECTED_PROMPT_SECTION = [
	"### Questions about a picture in the PDFs",
	"",
	"When the course works from pictures (artworks, objects, buildings, camera shots, plots or circuits to read) and recognising or reading the picture is part of what is examined, ask about the picture itself, not about a description of it. Do it whenever seeing the picture matters, and whenever the learner asks for questions with pictures. Keep a question text-only when the picture adds nothing. Course PDFs hold their pictures inside them: there being no image files in the folder does not mean there are no pictures.",
	"",
	"1. **Find the page.** Use a page you already have, from the learner or from a `pdf` brief's page citations. If you have none, dispatch a `pdf` job asking which pages show which pictures, and continue when its brief arrives.",
	"2. **Cut the picture out.** Dispatch `visual` with `pdf: { path, page, plain: true }`. The maker crops the picture and shows it with no marks. Open the `brief` by naming the picture so the maker can tell it from everything else on the page. If text near it would give the answer away (a caption with the artist, title, place or date), say exactly which text the crop must leave out; otherwise say nothing about text.",
	"3. **Ask once it is there.** Don't ask the question in the turn you dispatch it: say in one line that the picture is coming and keep teaching, or end the turn. When the picture is delivered, ask the question, refer to it as the picture above, and never put the answer in the question text. If the maker's notes say text you wanted left out is still visible, ask something that text does not answer.",
	"4. If the maker reports that the picture is not on that page, nothing was shown: find the right page and try again, or ask without the picture.",
].join("\n");

describe("plan 057 part 2: teacher prompt and visual tool descriptions for plain PDF pictures", () => {
	// plan 057 part 2 rule 1: VISUAL_DESCRIPTION explains plain: true on pdf after "…so the maker can find it. "
	it("visual tool description documents plain: true on pdf after 'so the maker can find it.'", () => {
		const tools = jobTools({
			chatId: "test-chat",
			jobStore: {} as never,
			spawn: () => {},
		});
		assert.ok(
			tools.visual.description.includes(EXPECTED_VISUAL_INSERT),
			`expected visual.description to contain:\n${EXPECTED_VISUAL_INSERT}\nactual:\n${tools.visual.description}`,
		);
	});

	// plan 057 part 2 rule 2: PLAIN_DESCRIPTION on pdf.plain
	it("visualInputSchema pdf.plain has PLAIN_DESCRIPTION", () => {
		const pdfSchema = visualInputSchema.properties.pdf;
		assert.equal(pdfSchema.properties.plain.description, EXPECTED_PLAIN_DESCRIPTION);
	});

	// plan 057 part 2 rule 2: pdf object description covers both annotated and plain crops
	it("visualInputSchema pdf object description covers annotated and plain crops", () => {
		const pdfSchema = visualInputSchema.properties.pdf;
		assert.equal(pdfSchema.description, EXPECTED_PDF_DESCRIPTION);
	});

	// plan 057 part 2 rule 3: 55-images.md section is present in the teacher's assembled system prompt
	it("teacher assembled system prompt includes the 'Questions about a picture in the PDFs' section", () => {
		const prompt = composeInstructions("teacher");
		assert.ok(
			prompt.includes(EXPECTED_PROMPT_SECTION),
			"expected teacher system prompt to include the Questions about a picture in the PDFs section",
		);
	});
});
