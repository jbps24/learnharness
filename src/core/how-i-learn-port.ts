import type { HowILearnEntry } from "./contracts/how-i-learn.ts";

export type HowILearnChange =
	| { action: "add"; text: string }
	| { action: "change"; id: string; text: string }
	| { action: "remove"; id: string };

export type ApplyHowILearnResult =
	| { ok: true; id: string; oldText?: string; newText?: string; revision: number; entries: HowILearnEntry[] }
	| { ok: false; error: string };

export type HowILearnApplier = (change: HowILearnChange) => ApplyHowILearnResult;

let applier: HowILearnApplier | null = null;

/** The server registers the store-backed applier when its how-i-learn module loads. */
export function setHowILearnApplier(fn: HowILearnApplier): void {
	applier = fn;
}

export function applyHowILearnChange(change: HowILearnChange): ApplyHowILearnResult {
	if (!applier) return { ok: false, error: "How I learn is not available." };
	return applier(change);
}
