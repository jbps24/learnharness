import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { ChatRecord, CourseMaterial, JobRecord, PlanTree } from "../src/core/contracts.ts";
import type { FormulaSheet } from "../src/core/contracts/formula-sheet.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import type { ChatStore, CreateJobInit, JobPatch, JobStore } from "../src/core/ports.ts";
import type { FormulaCollector } from "../src/agent/subagents/formula-collector.ts";
import { hasFormulaBlock } from "../src/core/index.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-queue-data-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { readFormulaFile, writeFormulaFile } = await import("../src/server/formula-file.ts");
const { createFormulaSheetQueue } = await import("../src/server/formula-sheet-queue.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { stores } = await import("../src/server/stores.ts");
const { abortTurn } = await import("../src/server/turn-runs.ts");
const { subscribe } = await import("../src/core/events.ts");
const { abortJob } = await import("../src/server/jobs.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function assistantCall(id: string, text: string, callId: string, question: string, nodeId = "n1"): LhMessage {
	return {
		id,
		role: "assistant",
		content: [
			{ type: "text", text },
			{ type: "toolCall", id: callId, name: "quiz", arguments: { nodeId, question, correctAnswer: "42" } },
		],
		stopReason: "toolUse",
	} as unknown as LhMessage;
}

function answerMsg(id: string, callId: string, text = "42"): LhMessage {
	const msg = newAnswerResult(callId, "quiz", {
		kind: "quiz",
		questionText: "Q",
		dontKnow: false,
		answers: [],
		text,
		answeredAt: "2026-12-07T00:00:00.000Z",
	});
	return { ...msg, id } as LhMessage;
}

function assistantReply(id: string, text = "Correct."): LhMessage {
	return { id, role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } as unknown as LhMessage;
}

function examMessages(count: number): LhMessage[] {
	const out: LhMessage[] = [];
	for (let i = 1; i <= count; i++) {
		out.push(
			assistantCall(`a${i}`, `From RS_2526.pdf task ${i}`, `q${i}`, `Solve task ${i}`),
			answerMsg(`r${i}`, `q${i}`),
			assistantReply(`rep${i}`),
		);
	}
	return out;
}

function baseMaterial(): CourseMaterial {
	return {
		files: [
			{ path: "/courses/RS_2526.pdf", addedAt: "2026-12-01T00:00:00.000Z", via: "learner", binding: true, status: "assigned", category: "exam" },
		],
		methods: [],
		conflicts: [],
	};
}

function baseTree(): PlanTree {
	return {
		version: 1,
		nodes: [{ id: "n1", title: "Eigenvalues" }],
		edges: [],
	};
}

function makeMemoryStores(chat: ChatRecord) {
	const chats = new Map<string, ChatRecord>([[chat.id, chat]]);
	const jobs = new Map<string, JobRecord>();
	let seq = 0;

	const chatStore: Pick<ChatStore, "getChat" | "setFormulaSheet"> = {
		getChat: (id) => chats.get(id) ?? null,
		setFormulaSheet: (id, sheet) => {
			const existing = chats.get(id);
			if (!existing) throw new Error(`Chat not found: ${id}`);
			chats.set(id, { ...existing, formulaSheet: sheet });
		},
	};

	const jobStore: Pick<JobStore, "createJob" | "updateJob"> & { all(): JobRecord[] } = {
		createJob(init: CreateJobInit) {
			const now = new Date().toISOString();
			const record: JobRecord = {
				id: `job_${++seq}`,
				kind: init.kind,
				chatId: init.chatId,
				toolCallId: init.toolCallId,
				status: "running",
				activity: init.activity ?? "starting",
				createdAt: now,
				updatedAt: now,
			};
			jobs.set(record.id, record);
			return record;
		},
		updateJob(id: string, patch: JobPatch) {
			const existing = jobs.get(id);
			if (!existing) return null;
			const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
			jobs.set(id, next);
			return next;
		},
		all: () => [...jobs.values()],
	};

	return { chatStore, jobStore, chats };
}

function makeChat(overrides: Partial<ChatRecord> = {}): ChatRecord {
	return {
		id: "chat_1",
		title: "Linear Algebra",
		createdAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:00.000Z",
		messages: examMessages(2),
		tree: baseTree(),
		courseMaterial: baseMaterial(),
		...overrides,
	};
}

function makeSheet(filePath: string, overrides: Partial<FormulaSheet> = {}): FormulaSheet {
	return {
		path: filePath,
		enabled: true,
		language: "en",
		started: false,
		nextId: 1,
		handled: [],
		entries: [],
		...overrides,
	};
}

describe("formula-file access", () => {
	// plan 049 part 3: readFormulaFile returns missing for nonexistent path
	it("returns missing when the file does not exist", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ff-missing-"));
		try {
			const res = readFormulaFile(path.join(dir, "nope.md"));
			assert.deepEqual(res, { ok: false, error: "missing" });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: readFormulaFile accepts regular files only
	it("returns failed for a directory", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ff-dir-"));
		try {
			const res = readFormulaFile(dir);
			assert.deepEqual(res, { ok: false, error: "failed" });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: readFormulaFile uses strict UTF-8 and returns failed on invalid UTF-8
	it("refuses non-UTF-8 files and leaves them unchanged", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ff-utf8-"));
		try {
			const filePath = path.join(dir, "bad.md");
			const raw = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
			fs.writeFileSync(filePath, raw);
			assert.deepEqual(readFormulaFile(filePath), { ok: false, error: "failed" });
			assert.deepEqual(fs.readFileSync(filePath), raw);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: readFormulaFile keeps a leading BOM
	it("keeps a UTF-8 BOM when reading", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ff-bom-"));
		try {
			const filePath = path.join(dir, "bom.md");
			fs.writeFileSync(filePath, "\uFEFF# Formulas\n", "utf-8");
			const res = readFormulaFile(filePath);
			assert.equal(res.ok, true);
			if (res.ok) assert.equal(res.text, "\uFEFF# Formulas\n");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: readFormulaFile follows symlinks and writeFormulaFile writes realPath with mode & 0o777
	it("follows symlinks, updates the target while keeping the symlink, and preserves mode 600", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ff-sym-"));
		try {
			const target = path.join(dir, "target.md");
			const link = path.join(dir, "link.md");
			fs.writeFileSync(target, "# Old\n", { mode: 0o600 });
			fs.chmodSync(target, 0o600);
			fs.symlinkSync(target, link);

			const read = readFormulaFile(link);
			assert.equal(read.ok, true);
			if (!read.ok) return;
			assert.equal(read.realPath, fs.realpathSync(target));
			assert.equal(read.mode & 0o777, 0o600);

			writeFormulaFile(read.realPath, "# Updated\n", read.mode);
			assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
			assert.equal(fs.readFileSync(target, "utf-8"), "# Updated\n");
			assert.equal(fs.statSync(target).mode & 0o777, 0o600);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("formula-sheet queue", () => {
	// plan 049 part 3: collects unhandled answered exam questions, syncs file, and second kick makes no model call
	it("collects two answered exam questions, writes the file, marks both handled, and skips model call on second kick", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-basic-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let calls = 0;
			const collector: FormulaCollector = async (input) => {
				calls += 1;
				assert.deepEqual(input.questions.map((q) => q.key), ["a1:q1", "a2:q2"]);
				return {
					value: {
						language: "en",
						results: [
							{ from: 1, result: "right" },
							{ from: 2, result: "right" },
						],
						newEntries: [
							{
								nodeId: "n1",
								title: "Eigenvalue Recipe",
								formulas: ["$\\det(A-\\lambda I)=0$"],
								steps: ["Solve characteristic polynomial"],
								example: { source: "RS_2526", text: "$\\lambda = 2$" },
								route: null,
								exams: [{ exam: "RS_2526", from: 1 }],
							},
						],
						newQuestions: [],
						seenAgain: [],
					},
					routes: [],
				};
			};

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector,
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(calls, 1);

			const updated = chatStore.getChat(chat.id)!.formulaSheet!;
			assert.equal(updated.started, true);
			assert.deepEqual(updated.handled, ["a1:q1", "a2:q2"]);
			assert.equal(updated.entries.length, 1);
			const disk = fs.readFileSync(filePath, "utf-8");
			assert.equal(hasFormulaBlock(disk, chat.id), true);
			assert.match(disk, /Eigenvalue Recipe/);

			await queue.kick(chat.id);
			assert.equal(calls, 1);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: queue stops unless chat exists, is not practice, sheet is enabled, and plan has nodes
	it("does nothing for missing chat, practice chat, disabled sheet, or plan without nodes", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-guards-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			let calls = 0;
			const collector: FormulaCollector = async () => {
				calls += 1;
				return { value: { language: "en", results: [], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
			};

			for (const chat of [
				makeChat({ id: "c_practice", kind: "practice", formulaSheet: makeSheet(filePath) }),
				makeChat({ id: "c_disabled", formulaSheet: makeSheet(filePath, { enabled: false }) }),
				makeChat({ id: "c_no_nodes", tree: { version: 1, nodes: [], edges: [] }, formulaSheet: makeSheet(filePath) }),
			]) {
				const { chatStore, jobStore } = makeMemoryStores(chat);
				const queue = createFormulaSheetQueue({
					chatStore,
					jobStore,
					collector,
					readFile: readFormulaFile,
					writeFile: writeFormulaFile,
				});
				await queue.kick("unknown_chat");
				await queue.kick(chat.id);
			}
			assert.equal(calls, 0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: missing or unreadable file saves error and stops with no model call
	it("sets error missing without calling the collector when the file is missing", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-missing-"));
		try {
			const filePath = path.join(dir, "missing.md");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);
			let calls = 0;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					calls += 1;
					return { value: { language: "en", results: [], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(calls, 0);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, "missing");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: failing collector sets error failed, leaves file and handled alone, and next kick retries
	it("sets error failed, leaves file and handled untouched on failure, and retries on next kick", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-retry-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "# Existing\n");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let attempt = 0;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					attempt += 1;
					if (attempt === 1) throw new Error("boom");
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "unclear" },
								{ from: 2, result: "unclear" },
							],
							newEntries: [],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, "failed");
			assert.deepEqual(chatStore.getChat(chat.id)?.formulaSheet?.handled, []);
			assert.equal(fs.readFileSync(filePath, "utf-8"), "# Existing\n");

			await queue.kick(chat.id);
			assert.equal(attempt, 2);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, undefined);
			assert.deepEqual(chatStore.getChat(chat.id)?.formulaSheet?.handled, ["a1:q1", "a2:q2"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: fewest failed attempts first, then transcript order, skipping after 3 failures
	it("skips a question after 3 failed attempts and prioritizes fewest failed attempts first", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-skip3-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({
				messages: examMessages(1),
				formulaSheet: makeSheet(filePath),
			});
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const seenKeys: string[][] = [];
			let shouldFail = true;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async (input) => {
					seenKeys.push(input.questions.map((q) => q.key));
					if (shouldFail) throw new Error("fail");
					return { value: { language: "en", results: [{ from: 1, result: "right" }], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			// 3 failures on a1:q1
			await queue.kick(chat.id);
			await queue.kick(chat.id);
			await queue.kick(chat.id);
			assert.equal(seenKeys.length, 3);

			// Add a2:q2 and stop failing: a1:q1 is skipped (3 failures), only a2:q2 is collected
			shouldFail = false;
			chatStore.getChat(chat.id)!.messages.push(...examMessages(2).slice(3));
			await queue.kick(chat.id);
			assert.equal(seenKeys.length, 4);
			assert.deepEqual(seenKeys[3], ["a2:q2"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: fewest failed attempts first — a question with 1 failure comes after a fresh newer one
	it("collects a question with no failures before an older one that failed once", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-order-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({ messages: examMessages(1), formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const seenKeys: string[][] = [];
			let shouldFail = true;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async (input) => {
					seenKeys.push(input.questions.map((q) => q.key));
					if (shouldFail) throw new Error("fail");
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			shouldFail = false;
			chat.messages.push(...examMessages(2).slice(3));
			await queue.kick(chat.id);
			assert.deepEqual(seenKeys[1], ["a2:q2", "a1:q1"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: unreadable file before the model call → error failed, no model call
	it("sets error failed without a model call when the first read fails", async () => {
		const chat = makeChat({ formulaSheet: makeSheet("/nowhere/f.md") });
		const { chatStore, jobStore } = makeMemoryStores(chat);
		let calls = 0;
		const queue = createFormulaSheetQueue({
			chatStore,
			jobStore,
			collector: async () => {
				calls += 1;
				return { value: { language: "en", results: [], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
			},
			readFile: () => ({ ok: false, error: "failed" }),
			writeFile: writeFormulaFile,
		});
		await queue.kick(chat.id);
		assert.equal(calls, 0);
		assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, "failed");
	});

	// plan 049 part 3: a read that fails after the model call → error failed, file untouched
	it("sets error failed and leaves the file when the re-read after the call fails", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-reread-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "# Keep\n");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);
			let reads = 0;
			let writes = 0;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => ({
					value: {
						language: "en",
						results: [
							{ from: 1, result: "right" },
							{ from: 2, result: "right" },
						],
						newEntries: [
							{
								nodeId: "n1",
								title: "X",
								formulas: ["$x$"],
								steps: ["s"],
								example: { source: "RS_2526", text: "e" },
								route: null,
								exams: [{ exam: "RS_2526", from: 1 }],
							},
						],
						newQuestions: [],
						seenAgain: [],
					},
					routes: [],
				}),
				readFile: (p) => {
					reads += 1;
					return reads === 1 ? readFormulaFile(p) : { ok: false, error: "failed" };
				},
				writeFile: (...args) => {
					writes += 1;
					writeFormulaFile(...args);
				},
			});
			await queue.kick(chat.id);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, "failed");
			assert.equal(writes, 0);
			assert.equal(fs.readFileSync(filePath, "utf-8"), "# Keep\n");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: save only when the sheet changed; failed batch job ends as error
	it("does not save or write when nothing changed, and a failed batch job ends as error", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-nochange-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);
			let saves = 0;
			let writes = 0;
			const origSet = chatStore.setFormulaSheet.bind(chatStore);
			chatStore.setFormulaSheet = (id, sheet) => {
				saves += 1;
				origSet(id, sheet);
			};
			let fail = true;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					if (fail) throw new Error("boom");
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: (...args) => {
					writes += 1;
					writeFormulaFile(...args);
				},
			});
			await queue.kick(chat.id);
			assert.equal(jobStore.all()[0]?.status, "error");
			fail = false;
			await queue.kick(chat.id);
			saves = 0;
			writes = 0;
			await queue.kick(chat.id);
			assert.equal(saves, 0);
			assert.equal(writes, 0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: works through batches one by one and stops at the first failure
	it("stops at the first failing batch without running later batches", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-batches-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			// 7 questions -> 2 batches (6 + 1)
			const chat = makeChat({
				messages: examMessages(7),
				formulaSheet: makeSheet(filePath),
			});
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let calls = 0;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					calls += 1;
					throw new Error("first batch failed");
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(calls, 1);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, "failed");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: re-reads record after model call and drops result if sheet gone or disabled
	it("writes nothing and drops the result if disabled during the collector call", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-disable-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "# Keep\n");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					const current = chatStore.getChat(chat.id)!.formulaSheet!;
					chatStore.setFormulaSheet(chat.id, { ...current, enabled: false });
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [
								{
									nodeId: "n1",
									title: "Should Not Write",
									formulas: ["$x=1$"],
									steps: ["Step"],
									example: { source: "RS_2526", text: "1" },
									route: null,
									exams: [{ exam: "RS_2526", from: 1 }],
								},
							],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(fs.readFileSync(filePath, "utf-8"), "# Keep\n");
			assert.deepEqual(chatStore.getChat(chat.id)?.formulaSheet?.entries, []);
			assert.deepEqual(chatStore.getChat(chat.id)?.formulaSheet?.handled, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: re-reads file after model call and syncs, preserving edits
	it("preserves edits made to the file during a collector call", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-edit-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			const initial = [
				`<!-- lh:formulas ${"chat_1"} -->`,
				"<!-- lh:entry f1 -->",
				"#### Old Title",
				"<!-- /lh:entry -->",
				`<!-- /lh:formulas ${"chat_1"} -->`,
				"",
			].join("\n");
			fs.writeFileSync(filePath, initial);

			const chat = makeChat({
				formulaSheet: makeSheet(filePath, {
					started: true,
					nextId: 2,
					entries: [
						{
							id: "f1",
							nodeId: "n1",
							title: "Old Title",
							formulas: ["$a$"],
							steps: ["s"],
							example: { source: "RS_2526", text: "t" },
							exams: ["RS_2526"],
							written: "old-fp",
						},
					],
				}),
			});
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					// User edits f1 while model is running
					const edited = initial.replace("#### Old Title", "#### User Edited Title");
					fs.writeFileSync(filePath, edited);
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			const disk = fs.readFileSync(filePath, "utf-8");
			assert.match(disk, /User Edited Title/);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.entries[0]?.frozen, "edited");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: uses fresh sheet path after model call
	it("writes to the new file when the sheet path changes during the collector call", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-pathchange-"));
		try {
			const oldPath = path.join(dir, "old.md");
			const newPath = path.join(dir, "new.md");
			fs.writeFileSync(oldPath, "# Old\n");
			fs.writeFileSync(newPath, "# New\n");
			const chat = makeChat({ formulaSheet: makeSheet(oldPath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					const current = chatStore.getChat(chat.id)!.formulaSheet!;
					chatStore.setFormulaSheet(chat.id, { ...current, path: newPath });
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [
								{
									nodeId: "n1",
									title: "Moved Entry",
									formulas: ["$x$"],
									steps: ["s"],
									example: { source: "RS_2526", text: "e" },
									route: null,
									exams: [{ exam: "RS_2526", from: 1 }],
								},
							],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(fs.readFileSync(oldPath, "utf-8"), "# Old\n");
			assert.match(fs.readFileSync(newPath, "utf-8"), /Moved Entry/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: kick during a run looks again at the end and all kick promises resolve
	it("picks up a new question when kicked during an active run and resolves all kick promises", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-rekick-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({
				messages: examMessages(1),
				formulaSheet: makeSheet(filePath),
			});
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let call = 0;
			let releaseFirst!: () => void;
			const firstStarted = new Promise<void>((r) => {
				releaseFirst = r;
			});
			let continueFirst!: () => void;
			const gate = new Promise<void>((r) => {
				continueFirst = r;
			});

			const seen: string[][] = [];
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async (input) => {
					call += 1;
					seen.push(input.questions.map((q) => q.key));
					if (call === 1) {
						releaseFirst();
						await gate;
					}
					return { value: { language: "en", results: [{ from: 1, result: "right" }], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			const p1 = queue.kick(chat.id);
			await firstStarted;
			chat.messages.push(...examMessages(2).slice(3));
			const p2 = queue.kick(chat.id);
			continueFirst();

			await Promise.all([p1, p2]);
			assert.deepEqual(seen, [["a1:q1"], ["a2:q2"]]);
			assert.deepEqual(chatStore.getChat(chat.id)?.formulaSheet?.handled, ["a1:q1", "a2:q2"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: cancel stops the run without setting error
	it("cancel aborts the running collector without setting error", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-cancel-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({ formulaSheet: makeSheet(filePath) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let started!: () => void;
			const startedP = new Promise<void>((r) => {
				started = r;
			});
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: (input) => {
					started();
					return new Promise((_, reject) => {
						input.abortSignal.addEventListener("abort", () => reject(new Error("aborted")));
					});
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			const run = queue.kick(chat.id);
			await startedP;
			queue.cancel(chat.id);
			await run;
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, undefined);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: job row per batch with usage folding and clearing error on success
	it("creates a pdf job with formula-sheet: prefix, folds usage, and clears error on success", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-job-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({ formulaSheet: makeSheet(filePath, { error: "failed" }) });
			const { chatStore, jobStore } = makeMemoryStores(chat);

			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async (input) => {
					input.onUsage?.({ input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, "openai:gpt-4o");
					return {
						value: {
							language: "en",
							results: [
								{ from: 1, result: "right" },
								{ from: 2, result: "right" },
							],
							newEntries: [],
							newQuestions: [],
							seenAgain: [],
						},
						routes: [],
					};
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			const jobs = jobStore.all();
			assert.equal(jobs.length, 1);
			assert.equal(jobs[0]?.kind, "pdf");
			assert.match(jobs[0]?.toolCallId ?? "", /^formula-sheet:\d+:chat_1$/);
			assert.equal(jobs[0]?.activity, "collecting formulas");
			assert.equal(jobs[0]?.status, "done");
			assert.equal(jobs[0]?.usage?.model, "openai:gpt-4o");
			assert.equal(jobs[0]?.usage?.inputTokens, 100);
			assert.equal(jobs[0]?.usage?.outputTokens, 20);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.error, undefined);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: aborting the job in Background agents stops the run and counts as a failure
	it("stops the run and sets error failed when the job is aborted via abortJob", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-jobabort-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = stores.chatStore.createChat("Job Abort Queue");
			stores.chatStore.saveTree(chat.id, baseTree());
			stores.chatStore.saveMessages(chat.id, examMessages(1));
			stores.chatStore.setCourseMaterial(chat.id, baseMaterial());
			stores.chatStore.setFormulaSheet(chat.id, makeSheet(filePath));

			let started!: () => void;
			const startedP = new Promise<void>((r) => {
				started = r;
			});

			const queue = createFormulaSheetQueue({
				chatStore: stores.chatStore,
				jobStore: stores.jobStore,
				collector: (input) => {
					started();
					return new Promise((_, reject) => {
						input.abortSignal.addEventListener("abort", () => reject(new Error("aborted")));
					});
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			const run = queue.kick(chat.id);
			await startedP;
			const job = stores.jobStore.listJobs(chat.id).find((j) => j.toolCallId.startsWith("formula-sheet:"));
			assert.ok(job);
			abortJob(job.id);
			await run;
			assert.equal(stores.chatStore.getChat(chat.id)?.formulaSheet?.error, "failed");
			assert.equal(stores.jobStore.listJobs(chat.id).find((j) => j.id === job.id)?.status, "error");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// plan 049 part 3: syncs entries left over from an earlier run before collecting
	it("syncs leftover entries from an earlier run even when there are no new questions", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-leftover-"));
		try {
			const filePath = path.join(dir, "formulas.md");
			fs.writeFileSync(filePath, "");
			const chat = makeChat({
				messages: [],
				formulaSheet: makeSheet(filePath, {
					nextId: 2,
					entries: [
						{
							id: "f1",
							nodeId: "n1",
							title: "Leftover Entry",
							formulas: ["$E=mc^2$"],
							steps: ["Multiply"],
							example: { source: "RS_2526", text: "done" },
							exams: ["RS_2526"],
						},
					],
				}),
			});
			const { chatStore, jobStore } = makeMemoryStores(chat);

			let calls = 0;
			const queue = createFormulaSheetQueue({
				chatStore,
				jobStore,
				collector: async () => {
					calls += 1;
					return { value: { language: "en", results: [], newEntries: [], newQuestions: [], seenAgain: [] }, routes: [] };
				},
				readFile: readFormulaFile,
				writeFile: writeFormulaFile,
			});

			await queue.kick(chat.id);
			assert.equal(calls, 0);
			assert.match(fs.readFileSync(filePath, "utf-8"), /Leftover Entry/);
			assert.equal(chatStore.getChat(chat.id)?.formulaSheet?.started, true);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("formula-sheet chat-handler trigger", () => {
	// plan 049 part 3: chat-handler kicks queue in onFinish when not aborted and not practice
	it("kicks formulaSheetQueue after a finished turn in an enabled chat, and does not kick on an aborted turn", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fq-trigger-"));
		const prevKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "test-key";
		stores.settingsStore.writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-4o" } } },
		});
		try {
			// 1. Finished turn kicks the queue (missing file -> error: "missing" on next tick)
			const chat = stores.chatStore.createChat("Trigger Finished");
			stores.chatStore.saveTree(chat.id, baseTree());
			stores.chatStore.setFormulaSheet(chat.id, makeSheet(path.join(dir, "missing-finished.md")));

			const finishedSettled = new Promise<void>((resolve) => {
				const unsub = subscribe((ev) => {
					if (ev.type === "turn-settled" && ev.chatId === chat.id) {
						unsub();
						resolve();
					}
				});
			});

			const res1 = await handleChatRequest(
				new Request("http://localhost/api/chat", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "hello" } }),
				}),
				(opts) => {
					const listeners = new Set<(ev: unknown) => void>();
					const state = { systemPrompt: "", tools: [], messages: [...opts.messages] };
					return {
						state,
						subscribe: (fn: (ev: unknown) => void) => {
							listeners.add(fn);
							return () => listeners.delete(fn);
						},
						continue: async () => {
							const reply = { id: "msg_fin", role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" };
							state.messages.push(reply as never);
							for (const l of listeners) l({ type: "agent_end", messages: state.messages });
						},
						abort: () => {},
					} as never;
				},
			);
			assert.equal(res1.status, 200);
			await finishedSettled;
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(stores.chatStore.getChat(chat.id)?.formulaSheet?.error, "missing");

			// 2. Aborted turn does not kick the queue
			const abortedChat = stores.chatStore.createChat("Trigger Aborted");
			stores.chatStore.saveTree(abortedChat.id, baseTree());
			stores.chatStore.setFormulaSheet(abortedChat.id, makeSheet(path.join(dir, "missing-aborted.md")));

			let releaseAbort!: () => void;
			const waitAbort = new Promise<void>((r) => {
				releaseAbort = r;
			});
			const abortedSettled = new Promise<void>((resolve) => {
				const unsub = subscribe((ev) => {
					if (ev.type === "turn-settled" && ev.chatId === abortedChat.id) {
						unsub();
						resolve();
					}
				});
			});

			const res2 = await handleChatRequest(
				new Request("http://localhost/api/chat", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ chatId: abortedChat.id, input: { type: "text", text: "hello" } }),
				}),
				(opts) => {
					const listeners = new Set<(ev: unknown) => void>();
					const state = { systemPrompt: "", tools: [], messages: [...opts.messages] };
					return {
						state,
						subscribe: (fn: (ev: unknown) => void) => {
							listeners.add(fn);
							return () => listeners.delete(fn);
						},
						continue: async () => {
							await waitAbort;
							for (const l of listeners) l({ type: "agent_end", messages: state.messages });
						},
						abort: () => releaseAbort(),
					} as never;
				},
			);
			assert.equal(res2.status, 200);
			abortTurn(abortedChat.id);
			await abortedSettled;
			await new Promise((r) => setTimeout(r, 50));
			assert.equal(stores.chatStore.getChat(abortedChat.id)?.formulaSheet?.error, undefined);
		} finally {
			if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = prevKey;
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
