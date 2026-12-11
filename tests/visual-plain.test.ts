import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { buildSubagentSteer, type SteerMessage, type VisualResult } from "../src/core/contracts.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { annotationPlacementProblem } from "../src/agent/subagents/annotation-svg.ts";
import { headlessOverride, type HeadlessApi } from "../src/agent/subagents/headless.ts";
import { createJobRunner, visualModelOverride } from "../src/agent/subagents/runner.ts";
import { visualInputSchema } from "../src/agent/tools/jobs.ts";
import { LEARNER_IMAGE_HREF, runVisualMaker } from "../src/agent/subagents/visual-maker.ts";
import type { PdfFigureImage, PdfFigureSource } from "../src/agent/tools/pdf-figure.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { PATHS } from "../config.ts";

// 1x1 PNG (base64) for fake page/crop images and renderSvg results.
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const PLAIN_INSTRUCTIONS = `CUTTING A PICTURE OUT OF A PDF PAGE: the image you were given is one whole page of the learner's PDF.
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
  saying so and what the page shows instead.`;

const fakeHeadless: HeadlessApi = {
	available: () => true,
	unavailableReason: () => null,
	runDemo: async () => ({ consoleErrors: [], pageErrors: [], failedRequests: [], ok: true }),
	renderSvg: async () => Buffer.from(TINY_PNG_BASE64, "base64"),
	renderPdfPages: async () => [],
};

function capturingFauxEngine(steps: FauxResponseStep[]) {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	const contexts: unknown[] = [];
	const streamFn: PiEngine["streamFn"] = (model, context, options) => {
		contexts.push(context);
		return faux.streamSimple(model, context, options);
	};
	return { engine: { model: faux.getModel(), streamFn } satisfies PiEngine, contexts };
}

function toolsFromContext(context: unknown): Array<{ name: string; description?: string; parameters?: unknown }> {
	// The context is a transcript: tool declarations ride on its system message.
	return getCurrentTools((context as { messages: Parameters<typeof getCurrentTools>[0] }).messages);
}

function systemTextFromContext(context: unknown): string {
	const c = context as { systemPrompt?: string; messages?: Array<{ role?: string; content?: unknown }> };
	if (typeof c.systemPrompt === "string") return c.systemPrompt;
	const sys = c.messages?.find((m) => m.role === "system");
	if (!sys) return "";
	if (typeof sys.content === "string") return sys.content;
	if (Array.isArray(sys.content)) return sys.content.map((p: { text?: string }) => p.text ?? "").join("");
	return "";
}

function firstUserTextFromContext(context: unknown): string {
	const messages = (context as { messages?: Array<{ role?: string; content?: unknown }> }).messages ?? [];
	const user = messages.find((m) => m.role === "user");
	if (!user) return "";
	if (typeof user.content === "string") return user.content;
	if (Array.isArray(user.content)) return user.content.map((p: { text?: string }) => p.text ?? "").join("");
	return "";
}

function toolResultsFromContext(context: unknown): Array<{ toolName?: string; isError?: boolean; text: string }> {
	const messages = (context as { messages?: Array<{ role?: string; toolName?: string; isError?: boolean; content?: unknown }> }).messages ?? [];
	return messages
		.filter((m) => m.role === "toolResult")
		.map((m) => ({
			toolName: m.toolName,
			isError: m.isError,
			text: Array.isArray(m.content) ? m.content.map((c: { text?: string }) => c.text ?? "").join("") : String(m.content ?? ""),
		}));
}

function fakePdfSource(opts?: {
	path?: string;
	page?: number;
	pageWidth?: number;
	pageHeight?: number;
	cropWidth?: number;
	cropHeight?: number;
}): PdfFigureSource {
	const pdfPath = opts?.path ?? "/tmp/lecture.pdf";
	const page = opts?.page ?? 3;
	const pageImage: PdfFigureImage = {
		path: pdfPath,
		snapshotId: "page-snap-1",
		mimeType: "image/png",
		data: TINY_PNG_BASE64,
		width: opts?.pageWidth ?? 800,
		height: opts?.pageHeight ?? 600,
		page,
	};
	const cropImage: PdfFigureImage = {
		path: pdfPath,
		snapshotId: "crop-snap-1",
		mimeType: "image/png",
		data: TINY_PNG_BASE64,
		width: opts?.cropWidth ?? 200,
		height: opts?.cropHeight ?? 160,
		page,
		crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
	};
	return {
		path: pdfPath,
		page,
		pageImage,
		crop: async () => cropImage,
		imageFor: (id) => (id === pageImage.snapshotId ? pageImage : id === cropImage.snapshotId ? cropImage : undefined),
		close: async () => {},
	};
}

function makeTestPdf(): Buffer {
	const objects = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
		"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] >>\nendobj\n",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objects) {
		offsets.push(Buffer.byteLength(pdf, "utf8"));
		pdf += obj;
	}
	const xrefOffset = Buffer.byteLength(pdf, "utf8");
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i < offsets.length; i++) {
		pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(pdf, "utf8");
}

const createdChats: string[] = [];
const createdJobs: string[] = [];
const tempDirs: string[] = [];

afterEach(() => {
	visualModelOverride.current = undefined;
	headlessOverride.current = undefined;
	for (const id of createdChats.splice(0)) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* already gone */
		}
	}
	for (const id of createdJobs.splice(0)) {
		try {
			fs.unlinkSync(path.join(PATHS.data, "jobs", `${id}.json`));
		} catch {
			/* already gone */
		}
	}
	for (const dir of tempDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("visual-maker plain mode", () => {
	// plan 057 part 1 rules 3-4: plain mode offers only crop_page and deliver, uses PLAIN_INSTRUCTIONS, and formats the plain user prompt
	it("plain mode offers only crop_page and deliver; system prompt is PLAIN_INSTRUCTIONS", async () => {
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "The circuit diagram." }, { id: "d1" })], { stopReason: "toolUse" }),
		]);

		await runVisualMaker({ brief: "circuit diagram", pdf: fakePdfSource(), plain: true }, { engine, headless: fakeHeadless });

		assert.ok(contexts.length >= 1);
		const tools = toolsFromContext(contexts[0]);
		assert.deepEqual(
			tools.map((t) => t.name).sort(),
			["crop_page", "deliver"],
		);
		const deliverTool = tools.find((t) => t.name === "deliver")!;
		assert.equal(
			deliverTool.description,
			"Deliver your current crop to the lesson, unmarked. Call it only after you have looked at the crop and it holds the whole picture the brief names. notes: 1-2 sentences for the teacher: what the picture shows, and any text the brief asked you to leave out that is still visible.",
		);
		const params = deliverTool.parameters as { properties?: Record<string, { type?: string }>; required?: string[] };
		assert.deepEqual(Object.keys(params.properties ?? {}), ["notes"]);
		assert.equal(params.properties?.notes?.type, "string");
		assert.deepEqual(params.required, ["notes"]);

		const sys = systemTextFromContext(contexts[0]);
		assert.equal(sys, PLAIN_INSTRUCTIONS);

		const userText = firstUserTextFromContext(contexts[0]);
		assert.ok(userText.includes("Brief for ONE picture to cut out of the learner's PDF, unmarked (from the teacher, verbatim: it is everything you know):"));
		assert.ok(userText.includes("circuit diagram"));
		assert.ok(userText.includes("Page 3 of the learner's PDF follows: 800×600 px. Find the picture the brief names, then crop_page to it."));
	});

	// plan 057 part 1 rules 5-6: crop -> look -> deliver returns built SVG passing annotationPlacementProblem, crop snapshot, image.plain === true, page and crop
	it("crop -> look -> deliver returns the built SVG, crop snapshot, image.plain === true, page and crop", async () => {
		const { engine } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "Shows the waveform." }, { id: "d1" })], { stopReason: "toolUse" }),
		]);

		const pdf = fakePdfSource({ path: "/tmp/waves.pdf", page: 5, cropWidth: 320, cropHeight: 180 });
		const result = await runVisualMaker({ brief: "waveform", pdf, plain: true }, { engine, headless: fakeHeadless });

		assert.equal(
			result.svg,
			`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><image href="${LEARNER_IMAGE_HREF}" x="0" y="0" width="320" height="180"/></svg>`,
		);
		assert.equal(annotationPlacementProblem(result.svg, 320, 180), null);
		assert.equal(result.notes, "Shows the waveform.");
		assert.deepEqual(result.image, {
			path: "/tmp/waves.pdf",
			snapshotId: "crop-snap-1",
			page: 5,
			crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
			plain: true,
		});
	});

	// plan 057 part 1 rule 5: deliver with no successful crop so far returns error and delivers nothing
	it("deliver before any crop returns error and delivers nothing", async () => {
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "premature" }, { id: "d1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Picture not found on this page.")]),
		]);

		const result = await runVisualMaker({ brief: "missing figure", pdf: fakePdfSource(), plain: true }, { engine, headless: fakeHeadless });

		const toolResults = toolResultsFromContext(contexts[1]);
		assert.equal(toolResults.length, 1);
		assert.equal(toolResults[0]!.isError, true);
		assert.equal(toolResults[0]!.text, "ERROR: nothing to deliver: call crop_page first.");
		assert.equal(result.svg, "");
		assert.equal(result.image, undefined);
	});

	// plan 057 part 1 rule 5: deliver in the same reply as a successful crop returns error, while the crop still becomes current
	it("deliver in the same reply as a crop returns error and keeps the crop current", async () => {
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c1" }),
					fauxToolCall("deliver", { notes: "too soon" }, { id: "d1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "Looks good now." }, { id: "d2" })], { stopReason: "toolUse" }),
		]);

		const result = await runVisualMaker({ brief: "diagram", pdf: fakePdfSource(), plain: true }, { engine, headless: fakeHeadless });

		const toolResults = toolResultsFromContext(contexts[1]);
		const deliverErr = toolResults.find((r) => r.toolName === "deliver");
		assert.ok(deliverErr);
		assert.equal(deliverErr.isError, true);
		assert.equal(deliverErr.text, "ERROR: look at the crop first: it follows in the next message; call deliver after.");
		assert.equal(result.image?.plain, true);
		assert.equal(result.image?.snapshotId, "crop-snap-1");
		assert.equal(result.notes, "Looks good now.");
	});

	// plan 057 part 1 rule 5: reply with no tool calls returns FAILED with the reply text or fallback when empty
	it("reply with no tool calls returns FAILED with the reply text (or fallback when empty)", async () => {
		const { engine: engineWithText } = capturingFauxEngine([
			fauxAssistantMessage([fauxText("The figure is not on this page; it shows a table instead.")]),
		]);
		const resWithText = await runVisualMaker({ brief: "diagram", pdf: fakePdfSource(), plain: true }, { engine: engineWithText, headless: fakeHeadless });
		assert.equal(resWithText.svg, "");
		assert.equal(resWithText.image, undefined);
		assert.equal(resWithText.notes, "FAILED: The figure is not on this page; it shows a table instead.");

		const { engine: engineEmpty } = capturingFauxEngine([fauxAssistantMessage([fauxText("")])]);
		const resEmpty = await runVisualMaker({ brief: "diagram", pdf: fakePdfSource(), plain: true }, { engine: engineEmpty, headless: fakeHeadless });
		assert.equal(resEmpty.svg, "");
		assert.equal(resEmpty.image, undefined);
		assert.equal(resEmpty.notes, "FAILED: the maker delivered no picture");
	});

	// plan 057 part 1 rule 5: iteration limit in plain mode returns FAILED without delivering a picture
	it("iteration limit returns FAILED without delivering a picture", async () => {
		const { engine } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 0, y: 0, width: 100, height: 100 }, { id: "c1" })], { stopReason: "toolUse" }),
		]);

		const result = await runVisualMaker(
			{ brief: "diagram", pdf: fakePdfSource(), plain: true },
			{ engine, headless: fakeHeadless, maxIterations: 1 },
		);

		assert.equal(result.svg, "");
		assert.equal(result.image, undefined);
		assert.equal(result.notes, "FAILED: iteration limit (1) reached without a delivered picture.");
	});

	// plan 057 part 1 rule 5: unknown tool in plain mode returns ERROR naming crop_page or deliver
	it("unknown tool in plain mode returns error naming crop_page or deliver", async () => {
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: "<svg/>" }, { id: "w1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("aborting")]),
		]);

		await runVisualMaker({ brief: "diagram", pdf: fakePdfSource(), plain: true }, { engine, headless: fakeHeadless });

		const toolResults = toolResultsFromContext(contexts[1]);
		assert.equal(toolResults.length, 1);
		assert.equal(toolResults[0]!.isError, true);
		assert.equal(toolResults[0]!.text, 'ERROR: unknown tool "write_svg". Use crop_page or deliver.');
	});

	// plan 057 part 1 rule 1: plain false means today's behavior (PDF annotation)
	it("plain: false on PDF input uses annotation mode", async () => {
		const { engine, contexts } = capturingFauxEngine([fauxAssistantMessage([fauxText("no svg")])]);
		await runVisualMaker({ brief: "annotate", pdf: fakePdfSource(), plain: false }, { engine, headless: fakeHeadless });
		assert.deepEqual(
			toolsFromContext(contexts[0]).map((t) => t.name).sort(),
			["crop_page", "edit_svg", "render_svg", "write_svg"],
		);
	});

	// plan 057 part 1 rules 1-2: without plain (PDF annotation) and with plain on image-only input, annotation tools are offered
	it("without plain on PDF, or with plain on image-only input, annotation mode is used instead of plain mode", async () => {
		const { engine: pdfEngine, contexts: pdfContexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxText("no svg")]),
		]);
		await runVisualMaker({ brief: "annotate", pdf: fakePdfSource() }, { engine: pdfEngine, headless: fakeHeadless });
		assert.deepEqual(
			toolsFromContext(pdfContexts[0]).map((t) => t.name).sort(),
			["crop_page", "edit_svg", "render_svg", "write_svg"],
		);

		const { engine: imgEngine, contexts: imgContexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxText("no svg")]),
		]);
		await runVisualMaker(
			{
				brief: "annotate",
				image: { path: "/tmp/photo.png", snapshotId: "img-1", mimeType: "image/png", data: TINY_PNG_BASE64, width: 100, height: 100 },
				plain: true,
			},
			{ engine: imgEngine, headless: fakeHeadless },
		);
		assert.deepEqual(
			toolsFromContext(imgContexts[0]).map((t) => t.name).sort(),
			["edit_svg", "render_svg", "write_svg"],
		);
	});
});

describe("visual input schema", () => {
	// plan 057 part 1 rule 1 (text from part 2 rule 2): visualInputSchema.pdf gets an optional boolean `plain`
	it("pdf.plain is an optional boolean with PLAIN_DESCRIPTION", () => {
		const pdf = visualInputSchema.properties.pdf as unknown as {
			properties: Record<string, { type?: string; description?: string } | undefined>;
			required?: string[];
		};
		const plain = pdf.properties.plain;
		assert.ok(plain, "visualInputSchema.pdf has a plain property");
		assert.equal(plain.type, "boolean");
		assert.equal(
			plain.description,
			"Show the picture unmarked, cut out of the page, for a question about the picture itself. The brief names the picture and any text the crop must leave out.",
		);
		assert.deepEqual([...(pdf.required ?? [])].sort(), ["page", "path"]);
	});
});

describe("plain steer text", () => {
	// plan 057 part 1 rule 7: steerText formats plain result with page, path, notes, and question prompt
	it("steerText for a plain result contains page, path, notes, and Ask your question about it now", () => {
		const result: VisualResult = {
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80" viewBox="0 0 100 80"><image href="learner-image" x="0" y="0" width="100" height="80"/></svg>',
			notes: "Shows the cell diagram; caption left out.",
			image: { path: "/tmp/bio.pdf", snapshotId: "snap-1", page: 4, crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, plain: true },
		};
		const steer = buildSubagentSteer({ id: "job-1", kind: "visual", toolCallId: "tc-1" }, result);
		assert.equal(
			steer.content,
			'The picture from page 4 of "/tmp/bio.pdf" is cut out and shown in the lesson, unmarked. Maker notes: Shows the cell diagram; caption left out.\n' +
				"Ask your question about it now. Refer to it as the picture above and never put the answer in the question. If the notes say text you wanted left out is visible, ask something that text does not answer.",
		);

		const noNotes = buildSubagentSteer({ id: "job-2", kind: "visual", toolCallId: "tc-2" }, { ...result, notes: undefined });
		assert.ok(noNotes.content.includes("Maker notes: (none)."));

		const failure = buildSubagentSteer({ id: "job-3", kind: "visual", toolCallId: "tc-3" }, { svg: "", notes: "FAILED: not on page" });
		assert.equal(
			failure.content,
			"The figure could not be made: FAILED: not on page. Fall back to prose or mermaid, or re-call visual with a tighter brief.",
		);
	});
});

describe("runner plain passthrough", () => {
	// plan 057 part 1 rules 1-2, 6-7: runVisualJob passes plain from job input into runVisualMaker and delivers plain result
	it("Runner passes plain through from the job input", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plain-runner-"));
		tempDirs.push(dir);
		const pdfPath = path.join(dir, "sample.pdf");
		fs.writeFileSync(pdfPath, makeTestPdf());

		const chat = chatStore.createChat("Test: plain visual runner");
		createdChats.push(chat.id);
		const job = jobStore.createJob({
			kind: "visual",
			chatId: chat.id,
			toolCallId: "tc-plain-1",
			input: { brief: "the box on page 1", pdf: { path: pdfPath, page: 1, plain: true } },
		});
		createdJobs.push(job.id);

		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 0, y: 0, width: 100, height: 50 }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "Cut out the box." }, { id: "d1" })], { stopReason: "toolUse" }),
		]);
		visualModelOverride.current = engine;
		headlessOverride.current = fakeHeadless;

		const steers: SteerMessage[] = [];
		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (steer) => {
				steers.push(steer);
			},
		});

		await runner.runJob(job.id);

		assert.deepEqual(
			toolsFromContext(contexts[0]).map((t) => t.name).sort(),
			["crop_page", "deliver"],
		);
		const savedJob = jobStore.getJob(job.id);
		assert.equal(savedJob?.status, "done");
		const result = savedJob?.result as VisualResult | undefined;
		assert.equal(result?.image?.plain, true);
		assert.equal(result?.image?.page, 1);
		assert.equal(steers.length, 1);
		assert.ok(steers[0]!.content.includes("Ask your question about it now."));
	});

	// plan 057 part 1 rules 1-2: runner passes plain: pdfInput.plain === true, so plain false stays in annotation mode
	it("Runner keeps annotation mode for a job with plain: false", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plain-runner-"));
		tempDirs.push(dir);
		const pdfPath = path.join(dir, "sample.pdf");
		fs.writeFileSync(pdfPath, makeTestPdf());

		const chat = chatStore.createChat("Test: annotation visual runner");
		createdChats.push(chat.id);
		const job = jobStore.createJob({
			kind: "visual",
			chatId: chat.id,
			toolCallId: "tc-plain-false",
			input: { brief: "the box on page 1", pdf: { path: pdfPath, page: 1, plain: false } },
		});
		createdJobs.push(job.id);

		const { engine, contexts } = capturingFauxEngine([fauxAssistantMessage([fauxText("no svg")])]);
		visualModelOverride.current = engine;
		headlessOverride.current = fakeHeadless;

		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		await runner.runJob(job.id);

		assert.deepEqual(
			toolsFromContext(contexts[0]).map((t) => t.name).sort(),
			["crop_page", "edit_svg", "render_svg", "write_svg"],
		);
	});
});

describe("visual-maker plain mode multiple deliver calls", () => {
	// kills M1-677c74c6bb: a second deliver call in the same reply must not overwrite the first delivered result
	it("keeps the first deliver result when deliver is called twice in one reply", async () => {
		const { engine } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage(
				[
					fauxToolCall("deliver", { notes: "First notes." }, { id: "d1" }),
					fauxToolCall("deliver", { notes: "Second notes." }, { id: "d2" }),
				],
				{ stopReason: "toolUse" },
			),
		]);

		const result = await runVisualMaker({ brief: "diagram", pdf: fakePdfSource(), plain: true }, { engine, headless: fakeHeadless });

		assert.equal(result.notes, "First notes.");
		assert.equal(result.image?.plain, true);
		assert.equal(result.image?.snapshotId, "crop-snap-1");
	});
});

describe("crop_page wording in plain vs annotation mode", () => {
	// issue X-0: plain mode uses plain crop_page description, plain crop result, and plain superseded-crop wording
	it("plain mode crop_page description, result, and superseded result omit annotate/SVG wording", async () => {
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("crop_page", { x: 0, y: 0, width: 50, height: 50 }, { id: "c1" }),
					fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c2" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxToolCall("deliver", { notes: "Shows the picture." }, { id: "d1" })], { stopReason: "toolUse" }),
		]);

		await runVisualMaker(
			{ brief: "picture", pdf: fakePdfSource({ cropWidth: 320, cropHeight: 180 }), plain: true },
			{ engine, headless: fakeHeadless },
		);

		const cropTool = toolsFromContext(contexts[0]).find((t) => t.name === "crop_page")!;
		assert.equal(
			cropTool.description,
			"Crop the PDF page to the picture. x, y, width and height are a box in the pixels of the page image you were shown (origin top-left). The crop is re-rendered sharp from the PDF and shown back to you. If you request multiple crops in one reply, only the last successful crop is shown and used.",
		);

		const results = toolResultsFromContext(contexts[1]);
		assert.equal(results.length, 2);
		assert.equal(results[0]!.text, "Cropped: 320×180 px — superseded by a later successful crop in this reply. This preview is not shown.");
		assert.equal(
			results[1]!.text,
			"Cropped: 320×180 px — the crop follows in the next message. Look at it; when it holds the whole picture, call deliver.",
		);
	});

	// issue X-0: annotation mode keeps the existing crop_page description, crop result, and superseded-crop wording
	it("annotation mode keeps existing crop_page description and tool results unchanged", async () => {
		const pageSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><image href="${LEARNER_IMAGE_HREF}" x="0" y="0" width="800" height="600"/></svg>`;
		const cropSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160" viewBox="0 0 200 160"><image href="${LEARNER_IMAGE_HREF}" x="0" y="0" width="200" height="160"/></svg>`;
		const { engine, contexts } = capturingFauxEngine([
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: pageSvg }, { id: "w1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage(
				[
					fauxToolCall("crop_page", { x: 0, y: 0, width: 50, height: 50 }, { id: "c1" }),
					fauxToolCall("crop_page", { x: 10, y: 20, width: 100, height: 80 }, { id: "c2" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxToolCall("write_svg", { svg: cropSvg }, { id: "w2" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("crop_page", { x: 15, y: 25, width: 100, height: 80 }, { id: "c3" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("done")]),
		]);

		await runVisualMaker(
			{ brief: "figure", pdf: fakePdfSource({ pageWidth: 800, pageHeight: 600, cropWidth: 200, cropHeight: 160 }) },
			{ engine, headless: fakeHeadless },
		);

		const cropTool = toolsFromContext(contexts[0]).find((t) => t.name === "crop_page")!;
		assert.equal(
			cropTool.description,
			"Crop the PDF page to the figure. x, y, width and height are a box in the pixels of the page image you were shown (origin top-left). The crop is re-rendered sharp from the PDF and becomes the picture you annotate. If you request multiple crops in one reply, only the last successful crop is shown and used. A successful crop discards any SVG written so far.",
		);

		const results = toolResultsFromContext(contexts[4]);
		assert.equal(results.length, 5);
		assert.equal(
			results[1]!.text,
			"Cropped: 200×160 px — superseded by a later successful crop in this reply. This preview is not shown; do not annotate it. This crop discarded the SVG that preceded it.",
		);
		assert.equal(
			results[2]!.text,
			`Cropped: 200×160 px — the crop follows in the next message. It is now the picture you annotate: place it with <image href="${LEARNER_IMAGE_HREF}" … width="200" height="160"/>.`,
		);
		assert.equal(
			results[4]!.text,
			`Cropped: 200×160 px — the crop follows in the next message. It is now the picture you annotate: place it with <image href="${LEARNER_IMAGE_HREF}" … width="200" height="160"/>. Your earlier SVG was discarded; write_svg again.`,
		);
	});
});
