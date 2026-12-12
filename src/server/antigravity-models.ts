import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { PATHS } from "../../config.ts";
import { AGY_STRIPPED_ENV, getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { AGY_EFFORT_ORDER, AGY_MAX_FAMILIES, agyModelsState, parseAgyModels, validFamilyId, validFamilyName, type AgyFamily } from "../agent/antigravity/models-discovery.ts";
import { externalCliEnv } from "../core/auth-env.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { antigravityAvailable } from "./antigravity.ts";

export type RunAgyModels = (binary: string) => Promise<string>;
export type AntigravityModelsOutcome = "updated" | "unchanged" | "failed" | "disabled";

const FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "antigravity-models.json");
const MAX_FILE_BYTES = 256 * 1024;

const runCli: RunAgyModels = async (binary) => {
	const env = externalCliEnv();
	for (const name of AGY_STRIPPED_ENV) delete env[name];
	const { stdout } = await promisify(execFile)(binary, ["models"], { timeout: 15_000, maxBuffer: MAX_FILE_BYTES, env, windowsHide: true });
	return stdout;
};

/** Runs `agy models`. Any failure, including zero families, throws. */
export async function discoverAntigravityModels(run: RunAgyModels = runCli): Promise<AgyFamily[]> {
	const binary = getAntigravityBinary();
	if (!binary) throw new Error("The agy CLI was not found");
	const families = parseAgyModels(await run(binary));
	if (families.length === 0) throw new Error("agy models listed no usable families");
	return families;
}

function savedFamily(row: unknown): AgyFamily | null {
	if (!Array.isArray(row) || row.length !== 3) return null;
	const [id, name, efforts] = row as unknown[];
	if (!validFamilyId(id) || !validFamilyName(name) || !Array.isArray(efforts) || efforts.length === 0) return null;
	const canonical = AGY_EFFORT_ORDER.filter((effort) => efforts.includes(effort));
	return isDeepStrictEqual(canonical, efforts) ? [id, name, canonical] : null;
}

function loadSavedFamilies(): AgyFamily[] {
	try {
		if (fs.statSync(FILE).size > MAX_FILE_BYTES) return [];
		const saved: unknown = JSON.parse(fs.readFileSync(FILE, "utf-8"));
		if (typeof saved !== "object" || saved === null || (saved as { version?: unknown }).version !== 1) return [];
		const rows = (saved as { families?: unknown }).families;
		if (!Array.isArray(rows) || rows.length > AGY_MAX_FAMILIES) return [];
		const families = rows.map(savedFamily);
		return families.every((family) => family !== null) ? families : [];
	} catch { return []; /* Missing or unreadable: the bundled list stays in use. */ }
}

export function initializeAntigravityModels(): void {
	const state = agyModelsState();
	if (state.initialized) return;
	state.initialized = true;
	state.families = loadSavedFamilies();
}

async function check(run: RunAgyModels | undefined): Promise<AntigravityModelsOutcome> {
	const state = agyModelsState();
	let families: AgyFamily[];
	try { families = await discoverAntigravityModels(run); }
	catch (error) {
		console.warn("[antigravity] Model check failed; keeping the current list:", error instanceof Error ? error.message : error);
		return "failed";
	}
	if (isDeepStrictEqual(families, [...state.families])) return "unchanged";
	try { writeFileAtomicSync(FILE, JSON.stringify({ version: 1, families })); }
	catch { /* The list still switches for this run; it is checked again at the next start. */ }
	state.families = families;
	return "updated";
}

export function refreshAntigravityModels(run?: RunAgyModels): Promise<AntigravityModelsOutcome> {
	if (!antigravityAvailable()) return Promise.resolve("disabled");
	const state = agyModelsState();
	state.refreshing ??= check(run).finally(() => { state.refreshing = undefined; });
	return state.refreshing;
}
