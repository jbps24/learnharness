import type { LessonRecordDetails } from "./contracts/chat.ts";
import { derivePlanStatusesLh, type PlanTree } from "./contracts/plan.ts";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import { currentPass, currentPassMessages } from "./passes.ts";
import { readPluginQuestionMessageAnnotation } from "./plugin-questions.ts";

export interface TeachTag {
	nodeId: string;
	messageId: string;
	messageIndex: number;
}

/** Every teach-tagged quiz/explain call (built-in or plugin "posed" teach
 *  variant) in transcript order — including nodeIds no longer in the tree. */
export function teachTags(messages: readonly LhMessage[]): TeachTag[] {
	const tags: TeachTag[] = [];
	messages.forEach((m, messageIndex) => {
		if ((m as { role?: string }).role !== "assistant") return;
		const content = (m as { content?: unknown }).content;
		if (!Array.isArray(content)) return;
		for (const [contentIndex, block] of (content as Array<{ type?: string; name?: string; arguments?: unknown }>).entries()) {
			const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
			if (block.type !== "toolCall") continue;
			if (annotation.status !== "absent" ? annotation.status !== "posed" || annotation.snapshot.variant !== "teach" : block.name !== "quiz" && block.name !== "explain") continue;
			const input = annotation.status === "posed" ? annotation.snapshot.input : block.arguments;
			const nodeId = (input as { nodeId?: unknown } | undefined)?.nodeId;
			if (typeof nodeId !== "string") continue;
			tags.push({ nodeId, messageId: (m as { id?: string }).id ?? "", messageIndex });
		}
	});
	return tags;
}

export function unitIndexOf(tree: PlanTree, nodeId: string): number | null {
	if (!tree.units) return null;
	const index = tree.units.findIndex((u) => u.nodeIds.includes(nodeId));
	return index < 0 ? null : index;
}

/** null without units; otherwise the furthest unit any teach tag (whose node is in the tree) reached; 0 before any. */
export function currentUnitIndex(tree: PlanTree, messages: readonly LhMessage[]): number | null {
	if (!tree.units) return null;
	let max = 0;
	for (const tag of teachTags(currentPassMessages(messages))) {
		const index = unitIndexOf(tree, tag.nodeId);
		if (index !== null && index > max) max = index;
	}
	return max;
}

export function newestLessonRecord(
	messages: readonly LhMessage[],
): (LhMarkerMessage & { details: LessonRecordDetails }) | null {
	const ids = new Set(messages.map((m) => (m as { id?: string }).id));
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "custom" || m.customType !== "lesson-record") continue;
		const details = m.details as LessonRecordDetails | undefined;
		if (details && ids.has(details.firstKeptMessageId)) return m as LhMarkerMessage & { details: LessonRecordDetails };
	}
	return null;
}

export function finishedUnitIds(messages: readonly LhMessage[]): string[] {
	return newestLessonRecord(currentPassMessages(messages))?.details.finishedUnitIds ?? [];
}

export function unitCutDue(tree: PlanTree, messages: readonly LhMessage[]): boolean {
	if (currentPass(messages) === "overview") return false;
	const cur = currentUnitIndex(tree, messages);
	return cur !== null && cur > finishedUnitIds(messages).length;
}

/** Index of the newest pass-start whose transcript still awaits its cut, or -1. */
export function passCutIndex(messages: readonly LhMessage[]): number {
	const k = messages.findLastIndex((m) => m.role === "custom" && m.customType === "pass-start");
	if (k < 0) return -1;
	if (messages.slice(k + 1).some((m) => m.role === "custom" && m.customType === "lesson-record")) return -1;
	return teachTags(messages).some((tag) => tag.messageIndex < k) ? k : -1;
}

/** The newest pass-start exists, no lesson record follows it, and something was taught before it. */
export function passCutDue(messages: readonly LhMessage[]): boolean {
	return passCutIndex(messages) >= 0;
}

/** True when the tree has units, a next unit exists, and every node of the current unit is visited or current. */
export function atUnitEnd(tree: PlanTree, messages: readonly LhMessage[]): boolean {
	const cur = currentUnitIndex(tree, messages);
	if (cur === null || !tree.units || cur + 1 >= tree.units.length) return false;
	const statuses = derivePlanStatusesLh(tree, messages);
	return tree.units[cur]!.nodeIds.every((id) => statuses.current === id || statuses.visited.has(id));
}

/** Message index of the newest run of two or more consecutive teach tags in one unit (the focus unit's run)
 *  whose first tag lies after the newest record's kept message and whose unit differs from the record's
 *  current unit (with no record: from the pass's first run); -1 when none. */
export function recapCutIndex(tree: PlanTree, messages: readonly LhMessage[]): number {
	if (!tree.units) return -1;
	const pass = currentPassMessages(messages);
	const offset = messages.length - pass.length;
	const tags: { unit: string; messageIndex: number }[] = [];
	for (const tag of teachTags(pass)) {
		const index = unitIndexOf(tree, tag.nodeId);
		if (index !== null) tags.push({ unit: tree.units[index]!.id, messageIndex: tag.messageIndex });
	}
	const runs: { unit: string; length: number; messageIndex: number }[] = [];
	for (const tag of tags) {
		const last = runs[runs.length - 1];
		if (last && last.unit === tag.unit) last.length++;
		else runs.push({ unit: tag.unit, length: 1, messageIndex: tag.messageIndex });
	}
	const newest = runs.findLast((run) => run.length >= 2);
	if (!newest) return -1;
	const record = newestLessonRecord(pass);
	let baseline = runs[0]!.unit;
	if (record) {
		const kept = pass.findIndex((m) => (m as { id?: string }).id === record.details.firstKeptMessageId);
		if (newest.messageIndex <= kept) return -1;
		baseline = record.details.currentUnitId;
	}
	return newest.unit !== baseline ? offset + newest.messageIndex : -1;
}

export function recapCutDue(tree: PlanTree, messages: readonly LhMessage[]): boolean {
	return currentPass(messages) !== "overview" && recapCutIndex(tree, messages) >= 0;
}
