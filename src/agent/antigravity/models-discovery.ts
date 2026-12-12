import type { ThinkingLevel } from "@earendil-works/pi-ai";

export type AgyFamily = readonly [id: string, name: string, efforts: readonly ThinkingLevel[]];

export const AGY_MAX_FAMILIES = 100;
export const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly ThinkingLevel[];

const ID_PATTERN = /^([a-z0-9][a-z0-9.-]*)-(low|medium|high|xhigh|max)$/;
const NAME_PATTERN = /^([\s\S]*) \((low|medium|high|xhigh|max)\)$/i;
const FAMILY_ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;

/** Shared by the parser and the saved-file loader (plan 058). */
export function validFamilyName(name: unknown): name is string {
	// eslint-disable-next-line no-control-regex
	return typeof name === "string" && name.length > 0 && name.length <= 128 && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
}

export function validFamilyId(id: unknown): id is string {
	return typeof id === "string" && id.length <= 256 && FAMILY_ID_PATTERN.test(id);
}

export interface AgyModelsState {
	families: readonly AgyFamily[];
	initialized: boolean;
	refreshing?: Promise<"updated" | "unchanged" | "failed" | "disabled">;
}
const STATE_KEY = Symbol.for("lh.antigravity-models");
const stateGlobal = globalThis as typeof globalThis & { [STATE_KEY]?: AgyModelsState };

/** Process-wide, so every module copy (Next bundles) sees the same list. */
export function agyModelsState(): AgyModelsState {
	return stateGlobal[STATE_KEY] ??= { families: [], initialized: false };
}

export function parseAgyModels(stdout: string): AgyFamily[] {
	const families = new Map<string, { name: string; efforts: Set<ThinkingLevel> }>();
	for (const line of stdout.split("\n")) {
		const tab = line.indexOf("\t");
		if (tab < 0) continue;
		const idMatch = ID_PATTERN.exec(line.slice(0, tab));
		const nameMatch = NAME_PATTERN.exec(line.slice(tab + 1).replace(/\r$/, ""));
		if (!idMatch || !nameMatch || idMatch[2] !== nameMatch[2]!.toLowerCase()) continue;
		const name = nameMatch[1]!.trim();
		if (!validFamilyName(name)) continue;
		const family = families.get(idMatch[1]!) ?? { name, efforts: new Set<ThinkingLevel>() };
		family.efforts.add(idMatch[2] as ThinkingLevel);
		families.set(idMatch[1]!, family);
		if (families.size > AGY_MAX_FAMILIES) throw new Error(`agy models lists more than ${AGY_MAX_FAMILIES} families`);
	}
	return [...families].map(([id, { name, efforts }]) => [id, name, AGY_EFFORT_ORDER.filter((effort) => efforts.has(effort))] as const);
}
