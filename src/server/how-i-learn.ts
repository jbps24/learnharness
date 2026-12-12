import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import {
	HOW_I_LEARN_MAX_ENTRIES,
	validateEntries,
	validateEntryText,
	type HowILearn,
	type HowILearnEntry,
} from "../core/contracts/how-i-learn.ts";
import { emit } from "../core/events.ts";
import {
	setHowILearnApplier,
	type ApplyHowILearnResult,
	type HowILearnChange,
} from "../core/how-i-learn-port.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

export type ReplaceHowILearnResult =
	| { ok: true; revision: number; entries: HowILearnEntry[] }
	| { ok: false; error: string; conflict?: boolean };

const FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "how-i-learn.json");

/** Missing, unreadable or invalid file: empty list, revision 0. Never rewrites the file. */
export function readHowILearn(): HowILearn {
	const empty: HowILearn = { revision: 0, entries: [] };
	try {
		const raw = JSON.parse(fs.readFileSync(FILE, "utf-8")) as unknown;
		if (typeof raw !== "object" || raw === null) return empty;
		const file = raw as { version?: unknown; revision?: unknown; entries?: unknown };
		if (file.version !== 1 || typeof file.revision !== "number" || !Number.isInteger(file.revision) || file.revision < 0) return empty;
		if (!Array.isArray(file.entries) || file.entries.length > HOW_I_LEARN_MAX_ENTRIES) return empty;
		const entries: HowILearnEntry[] = [];
		const ids = new Set<string>();
		for (const item of file.entries as unknown[]) {
			if (typeof item !== "object" || item === null) return empty;
			const { id, text } = item as { id?: unknown; text?: unknown };
			if (typeof id !== "string" || !id || ids.has(id) || typeof text !== "string") return empty;
			const checked = validateEntryText(text);
			if (!checked.ok) return empty;
			ids.add(id);
			entries.push({ id, text: checked.text });
		}
		return { revision: file.revision, entries };
	} catch {
		return empty;
	}
}

function write(revision: number, entries: HowILearnEntry[]): HowILearn {
	writeFileAtomicSync(FILE, `${JSON.stringify({ version: 1, revision, entries }, null, "\t")}\n`, { allowInPlaceFallback: true });
	emit("how-i-learn-changed", {});
	return { revision, entries };
}

/** Next free id number: above every id number in use. */
function nextIdNumber(ids: Iterable<string>): number {
	let max = 0;
	for (const id of ids) {
		const match = /^e(\d+)$/.exec(id);
		if (match) max = Math.max(max, Number(match[1]));
	}
	return max + 1;
}

export function applyHowILearn(change: HowILearnChange): ApplyHowILearnResult {
	const current = readHowILearn();
	if (change.action === "remove") {
		const old = current.entries.find((e) => e.id === change.id);
		if (!old) return { ok: false, error: `Unknown entry id: ${change.id}` };
		const saved = write(current.revision + 1, current.entries.filter((e) => e.id !== change.id));
		return { ok: true, id: old.id, oldText: old.text, ...saved };
	}
	if (change.action === "change") {
		const old = current.entries.find((e) => e.id === change.id);
		if (!old) return { ok: false, error: `Unknown entry id: ${change.id}` };
		const checked = validateEntryText(change.text);
		if (!checked.ok) return checked;
		const saved = write(current.revision + 1, current.entries.map((e) => (e.id === old.id ? { id: e.id, text: checked.text } : e)));
		return { ok: true, id: old.id, oldText: old.text, newText: checked.text, ...saved };
	}
	const checked = validateEntryText(change.text);
	if (!checked.ok) return checked;
	if (current.entries.length >= HOW_I_LEARN_MAX_ENTRIES) {
		return { ok: false, error: `The list is full (${HOW_I_LEARN_MAX_ENTRIES} entries). Change or remove an entry first.` };
	}
	const id = `e${nextIdNumber(current.entries.map((e) => e.id))}`;
	const saved = write(current.revision + 1, [...current.entries, { id, text: checked.text }]);
	return { ok: true, id, newText: checked.text, ...saved };
}

setHowILearnApplier(applyHowILearn);

export function replaceHowILearn(
	entries: ReadonlyArray<{ id?: string; text: string }>,
	expectedRevision: number,
): ReplaceHowILearnResult {
	const current = readHowILearn();
	if (current.revision !== expectedRevision) {
		return { ok: false, conflict: true, error: "The list changed while you were editing. Close and reopen to see the new list." };
	}
	const valid = validateEntries(entries);
	if (!valid.ok) return valid;
	const used = new Set<string>();
	const keep = valid.entries.map((e) => {
		if (e.id && !used.has(e.id)) {
			used.add(e.id);
			return e.id;
		}
		return undefined;
	});
	let next = nextIdNumber([...used, ...current.entries.map((e) => e.id)]);
	const result: HowILearnEntry[] = valid.entries.map((e, i) => ({ id: keep[i] ?? `e${next++}`, text: e.text }));
	return { ok: true, ...write(current.revision + 1, result) };
}
