import fs from "node:fs";
import path from "node:path";
import { PATHS } from "@/config";
import { hasFormulaBlock, type FormulaSheet } from "@/src/core";
import { formulaSheetQueue, getChat, readFormulaFile, stores } from "@/src/server";

const BAD_BODY = "Expected { enabled: boolean, path?: string, create?: boolean }";
const BAD_PATH = "Choose a .md file outside the app's data folder.";

function summaryOf(sheet: FormulaSheet): { enabled: boolean; fileName: string; error?: "missing" | "failed" } {
	return {
		enabled: sheet.enabled,
		fileName: path.basename(sheet.path),
		...(sheet.error ? { error: sheet.error } : {}),
	};
}

/** The path with symlinks resolved; a file that does not exist yet resolves through its folder. Null when the folder is missing too. */
function realPathOrParent(filePath: string): string | null {
	try {
		return fs.realpathSync(filePath);
	} catch {
		try {
			return path.join(fs.realpathSync(path.dirname(filePath)), path.basename(filePath));
		} catch {
			return null;
		}
	}
}

function insideDataFolder(real: string): boolean {
	let data = path.resolve(PATHS.data);
	try {
		data = fs.realpathSync(data);
	} catch {
		/* the folder does not exist yet: compare the plain path */
	}
	const rel = path.relative(data, real);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Return the chat's formula sheet summary, path, and optionally the file text (plan 052). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Not found" }, { status: 404 });
	if (record.kind === "practice" || !record.formulaSheet) return Response.json({ formulaSheet: null });
	const sheet = record.formulaSheet;
	const body: { formulaSheet: ReturnType<typeof summaryOf>; path: string; text?: string; readError?: "missing" | "failed" } = {
		formulaSheet: summaryOf(sheet),
		path: sheet.path,
	};
	if (sheet.enabled && new URL(req.url).searchParams.get("text") === "1") {
		const read = readFormulaFile(sheet.path);
		if (read.ok) body.text = read.text;
		else body.readError = read.error === "missing" ? "missing" : "failed";
	}
	return Response.json(body);
}

/** Turn formula collecting on or off for a chat, and pick or create its Markdown file (plan 049). */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Not found" }, { status: 404 });
	if (record.kind === "practice") return Response.json({ error: "Practice chats have no formula file." }, { status: 400 });

	const raw = await req.json().catch(() => null);
	const body = raw as { enabled?: unknown; path?: unknown; create?: unknown } | null;
	if (
		!body ||
		typeof body !== "object" ||
		Array.isArray(body) ||
		typeof body.enabled !== "boolean" ||
		(body.path !== undefined && typeof body.path !== "string") ||
		(body.create !== undefined && typeof body.create !== "boolean")
	) {
		return Response.json({ error: BAD_BODY }, { status: 400 });
	}

	// The queue may have saved while the body was read: take the sheet fresh, with no await before the save.
	const fresh = getChat(id);
	if (!fresh) return Response.json({ error: "Not found" }, { status: 404 });
	if (fresh.kind === "practice") return Response.json({ error: "Practice chats have no formula file." }, { status: 400 });
	const sheet = fresh.formulaSheet;

	if (!body.enabled) {
		if (!sheet) return Response.json({ formulaSheet: null });
		const next: FormulaSheet = { ...sheet, enabled: false };
		stores.chatStore.setFormulaSheet(id, next);
		formulaSheetQueue.cancel(id);
		return Response.json({ formulaSheet: summaryOf(next) });
	}

	const filePath = (body.path as string | undefined) ?? sheet?.path;
	if (!filePath || !path.isAbsolute(filePath) || !filePath.endsWith(".md")) {
		return Response.json({ error: BAD_PATH }, { status: 400 });
	}
	const real = realPathOrParent(filePath);
	if (real && insideDataFolder(real)) return Response.json({ error: BAD_PATH }, { status: 400 });

	if (body.create === true && real) {
		try {
			fs.writeFileSync(filePath, "", { flag: "wx" }); // an existing file is never emptied
		} catch {
			/* it exists, or cannot be created: the read below decides */
		}
	}
	const read = readFormulaFile(filePath);
	if (!read.ok) {
		return read.error === "missing"
			? Response.json({ error: "File not found" }, { status: 404 })
			: Response.json({ error: "This file can't be used." }, { status: 400 });
	}
	if (insideDataFolder(read.realPath)) return Response.json({ error: BAD_PATH }, { status: 400 });

	const base: FormulaSheet = sheet ?? {
		path: filePath,
		enabled: true,
		language: "en",
		started: false,
		nextId: 1,
		handled: [],
		entries: [],
	};
	const { error: _error, ...kept } = base;
	const hasBlock = hasFormulaBlock(read.text, id);
	const next: FormulaSheet = {
		...kept,
		path: filePath,
		enabled: true,
		started: hasBlock,
		entries: hasBlock
			? kept.entries
			: kept.entries.map(({ written: _written, frozen: _frozen, ...entry }) => entry),
	};
	stores.chatStore.setFormulaSheet(id, next);
	void formulaSheetQueue.kick(id);
	return Response.json({ formulaSheet: summaryOf(next) });
}
