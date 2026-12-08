import fs from "node:fs";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

export type ReadFormulaFileResult =
	| { ok: true; text: string; realPath: string; mode: number }
	| { ok: false; error: "missing" | "failed" };

/** Reads the user's Markdown file: symlinks followed, regular files only, strict UTF-8 with a BOM kept. */
export function readFormulaFile(filePath: string): ReadFormulaFileResult {
	let realPath: string;
	try {
		realPath = fs.realpathSync(filePath);
	} catch (error) {
		return { ok: false, error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "failed" };
	}
	try {
		const stat = fs.statSync(realPath);
		if (!stat.isFile()) return { ok: false, error: "failed" };
		const bytes = fs.readFileSync(realPath);
		const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
		return { ok: true, text, realPath, mode: stat.mode };
	} catch {
		return { ok: false, error: "failed" };
	}
}

/** Replaces the file at its real path, keeping its own permission bits. */
export function writeFormulaFile(realPath: string, text: string, mode: number): void {
	writeFileAtomicSync(realPath, text, { mode: mode & 0o777 });
}
