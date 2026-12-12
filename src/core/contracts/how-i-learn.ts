export interface HowILearnEntry {
	id: string;
	text: string;
}

export interface HowILearn {
	revision: number;
	entries: HowILearnEntry[];
}

export const HOW_I_LEARN_MAX_ENTRIES = 20;
export const HOW_I_LEARN_ENTRY_CAP = 200;

export type ValidateEntriesResult =
	| { ok: true; entries: Array<{ id?: string; text: string }> }
	| { ok: false; error: string };

/** Trims and collapses every run of line breaks (with surrounding blanks) to one space. */
export function normalizeEntryText(text: string): string {
	return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/** Checks one entry's text; returns the normalized text or the error. */
export function validateEntryText(text: string): { ok: true; text: string } | { ok: false; error: string } {
	const normalized = normalizeEntryText(text);
	if (!normalized) return { ok: false, error: "Text is required for add and change." };
	if (normalized.length > HOW_I_LEARN_ENTRY_CAP) return { ok: false, error: "Keep each entry under 200 characters." };
	return { ok: true, text: normalized };
}

export function validateEntries(
	entries: ReadonlyArray<{ id?: string; text: string }>,
): ValidateEntriesResult {
	if (entries.length > HOW_I_LEARN_MAX_ENTRIES) return { ok: false, error: "At most 20 entries." };
	const out: Array<{ id?: string; text: string }> = [];
	for (const entry of entries) {
		const checked = validateEntryText(entry.text);
		if (!checked.ok) return checked;
		out.push(entry.id === undefined ? { text: checked.text } : { id: entry.id, text: checked.text });
	}
	return { ok: true, entries: out };
}
