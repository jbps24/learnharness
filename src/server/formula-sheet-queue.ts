import type { FormulaCollector } from "../agent/subagents/formula-collector.ts";
import { registerJobAbort, unregisterJobAbort } from "../agent/subagents/aborts.ts";
import { accumulateJobUsage, piUsageToStep, type JobUsage } from "../core/contracts/jobs.ts";
import type { FormulaSheet } from "../core/contracts/formula-sheet.ts";
import { applyFormulaSubmit, answeredExamQuestions, formulaBatches, type AnsweredExamQuestion } from "../core/formula-collect.ts";
import { syncFormulaFile } from "../core/formula-file.ts";
import type { ChatStore, JobStore } from "../core/ports.ts";
import type { ReadFormulaFileResult } from "./formula-file.ts";

export interface FormulaSheetQueueDeps {
	chatStore: Pick<ChatStore, "getChat" | "setFormulaSheet">;
	jobStore: Pick<JobStore, "createJob" | "updateJob">;
	collector: FormulaCollector;
	readFile: (path: string) => ReadFormulaFileResult;
	writeFile: (realPath: string, text: string, mode: number) => void;
}

export interface FormulaSheetQueue {
	kick(chatId: string): Promise<void>;
	cancel(chatId: string): void;
}

const MAX_FAILED_ATTEMPTS = 3;
const INTERRUPTED = "Formula collection was interrupted.";

interface Pass {
	cancelled: boolean;
	controller?: AbortController;
}

interface ChatRun {
	dirty: boolean;
	pass?: Pass;
	promise: Promise<void>;
}

export function createFormulaSheetQueue(deps: FormulaSheetQueueDeps): FormulaSheetQueue {
	const runs = new Map<string, ChatRun>();
	/** Failed attempts per question in this app run, keyed by chat and question key. */
	const failures = new Map<string, number>();
	let seq = 0;

	const failureKey = (chatId: string, key: string): string => `${chatId}\u0000${key}`;

	/** Saves only when the sheet differs from the stored one. */
	function save(chatId: string, sheet: FormulaSheet): void {
		const current = deps.chatStore.getChat(chatId)?.formulaSheet;
		if (current && JSON.stringify(current) === JSON.stringify(sheet)) return;
		deps.chatStore.setFormulaSheet(chatId, sheet);
	}

	function withError(sheet: FormulaSheet, error: "missing" | "failed"): FormulaSheet {
		return { ...sheet, error };
	}

	function withoutError(sheet: FormulaSheet): FormulaSheet {
		const { error: _error, ...rest } = sheet;
		return rest;
	}

	/** The batch's model call, its job row and the apply-sync-write-save. Returns false to stop the run. */
	async function runBatch(chatId: string, batch: AnsweredExamQuestion[], pass: Pass): Promise<boolean> {
		const before = deps.chatStore.getChat(chatId);
		const sheetBefore = before?.formulaSheet;
		if (!before || !sheetBefore || !sheetBefore.enabled || !before.tree || !before.courseMaterial) return false;

		const job = deps.jobStore.createJob({
			kind: "pdf",
			chatId,
			toolCallId: `formula-sheet:${++seq}:${chatId}`,
			activity: "collecting formulas",
		});
		const controller = new AbortController();
		pass.controller = controller;
		registerJobAbort(job.id, controller);
		let usage: JobUsage | undefined;
		const keys = batch.map((q) => q.key);
		try {
			const result = await deps.collector({
				chatId,
				questions: batch,
				tree: before.tree,
				material: before.courseMaterial,
				entries: sheetBefore.entries,
				abortSignal: controller.signal,
				onUsage: (u, model) => {
					usage = accumulateJobUsage(usage, model, piUsageToStep(u));
					deps.jobStore.updateJob(job.id, { usage });
				},
			});
			if (pass.cancelled) {
				deps.jobStore.updateJob(job.id, { status: "error", error: INTERRUPTED, activity: "aborted" });
				return false;
			}
			// An abort from Background agents already ended the job row.
			if (controller.signal.aborted) throw new Error(INTERRUPTED);

			const fresh = deps.chatStore.getChat(chatId);
			const sheet = fresh?.formulaSheet;
			if (!fresh || !sheet || !sheet.enabled) {
				deps.jobStore.updateJob(job.id, { status: "done", activity: "dropped" });
				return false;
			}
			const applied = applyFormulaSubmit(sheet, result.value, result.routes, batch);
			save(chatId, applied);

			// Read, sync, write and save with no await in between.
			const read = deps.readFile(applied.path);
			if (!read.ok) {
				save(chatId, withError(applied, read.error));
				deps.jobStore.updateJob(job.id, { status: "error", error: `The formula file is ${read.error}.`, activity: "failed" });
				return false;
			}
			const tree = fresh.tree ?? before.tree;
			const synced = syncFormulaFile({ text: read.text, chatId, sheet: applied, tree });
			if (!synced.ok) {
				save(chatId, withError(applied, "failed"));
				deps.jobStore.updateJob(job.id, { status: "error", error: "The formula file could not be updated.", activity: "failed" });
				return false;
			}
			if (synced.text !== read.text) deps.writeFile(read.realPath, synced.text, read.mode);
			save(chatId, { ...synced.sheet, started: true });
			deps.jobStore.updateJob(job.id, { status: "done" });
			return true;
		} catch (error) {
			if (pass.cancelled) {
				deps.jobStore.updateJob(job.id, { status: "error", error: INTERRUPTED, activity: "aborted" });
				return false;
			}
			for (const key of keys) failures.set(failureKey(chatId, key), (failures.get(failureKey(chatId, key)) ?? 0) + 1);
			const current = deps.chatStore.getChat(chatId)?.formulaSheet;
			if (current && current.enabled) save(chatId, withError(current, "failed"));
			if (!controller.signal.aborted) {
				const message = error instanceof Error ? error.message : String(error);
				deps.jobStore.updateJob(job.id, { status: "error", error: message, activity: "failed" });
			}
			return false;
		} finally {
			unregisterJobAbort(job.id);
			if (pass.controller === controller) pass.controller = undefined;
		}
	}

	async function runPass(chatId: string, pass: Pass): Promise<void> {
		const record = deps.chatStore.getChat(chatId);
		const sheet = record?.formulaSheet;
		if (!record || record.kind === "practice" || !sheet || !sheet.enabled || !record.tree || record.tree.nodes.length === 0) return;

		const first = deps.readFile(sheet.path);
		if (!first.ok) {
			save(chatId, withError(sheet, first.error));
			return;
		}

		// Entries left over from an earlier run reach the file before anything new is collected.
		if (sheet.entries.length > 0) {
			const synced = syncFormulaFile({ text: first.text, chatId, sheet, tree: record.tree });
			if (!synced.ok) {
				save(chatId, withError(sheet, "failed"));
				return;
			}
			if (synced.text !== first.text) deps.writeFile(first.realPath, synced.text, first.mode);
			save(chatId, { ...synced.sheet, started: true });
		}

		const handled = new Set(deps.chatStore.getChat(chatId)?.formulaSheet?.handled ?? sheet.handled);
		const open = answeredExamQuestions(record.messages, record.courseMaterial)
			.map((q, order) => ({ q, order, failed: failures.get(failureKey(chatId, q.key)) ?? 0 }))
			.filter((x) => !handled.has(x.q.key) && x.failed < MAX_FAILED_ATTEMPTS)
			.sort((a, b) => a.failed - b.failed || a.order - b.order)
			.map((x) => x.q);

		for (const batch of formulaBatches(open)) {
			if (pass.cancelled) return;
			if (!(await runBatch(chatId, batch, pass))) return;
		}
		if (pass.cancelled) return;

		const current = deps.chatStore.getChat(chatId)?.formulaSheet;
		if (current?.enabled && current.error) save(chatId, withoutError(current));
	}

	return {
		kick(chatId: string): Promise<void> {
			const existing = runs.get(chatId);
			if (existing) {
				existing.dirty = true;
				return existing.promise;
			}
			const run: ChatRun = { dirty: false, promise: Promise.resolve() };
			runs.set(chatId, run);
			run.promise = (async () => {
				try {
					do {
						run.dirty = false;
						const pass: Pass = { cancelled: false };
						run.pass = pass;
						try {
							await runPass(chatId, pass);
						} catch (error) {
							console.error(`[formula-sheet ${chatId}]`, error);
						}
					} while (run.dirty);
				} finally {
					runs.delete(chatId);
				}
			})();
			return run.promise;
		},
		cancel(chatId: string): void {
			const pass = runs.get(chatId)?.pass;
			if (!pass) return;
			pass.cancelled = true;
			pass.controller?.abort();
		},
	};
}
