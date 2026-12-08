"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageResponse } from "./ai-elements/message";
import { useServerEvent, useServerResync } from "./server-events";
import { examNotesSections, type ExamNotesSection } from "./exam-notes-sections";

export interface ExamNotesViewProps {
	chatId: string;
	fileName?: string;
	/** The notes are read only while visible. */
	visible: boolean;
	/** Test seam: called when what the view shows changed. */
	onRender?: () => void;
}

export interface FormulaSheetInfo {
	enabled: boolean;
	fileName: string;
	error?: "missing" | "failed";
}

const NOTHING_COLLECTED = "Nothing collected yet. Answered exam tasks appear here.";
const FILE_MISSING = "File not found. Choose it again in the chat's right-click menu.";
const NOT_READ = "The exam notes could not be read.";

function sheetUrl(chatId: string, text: boolean): string {
	return `/api/chats/${encodeURIComponent(chatId)}/formula-sheet${text ? "?text=1" : ""}`;
}

/** Whether exam notes are on for the session: read when the session opens, on
 *  `chats-changed` and on a server resync (plan 052). */
export function useFormulaSheetInfo(chatId: string): FormulaSheetInfo | null {
	const [info, setInfo] = useState<{ chatId: string; sheet: FormulaSheetInfo | null } | null>(null);
	const requestRef = useRef(0);
	const load = useCallback(async () => {
		const id = ++requestRef.current;
		try {
			const response = await fetch(sheetUrl(chatId, false));
			if (!response.ok) return;
			const body = (await response.json()) as { formulaSheet?: FormulaSheetInfo | null };
			if (id !== requestRef.current) return;
			const sheet = body.formulaSheet ?? null;
			setInfo((prev) => (prev && prev.chatId === chatId && JSON.stringify(prev.sheet) === JSON.stringify(sheet) ? prev : { chatId, sheet }));
		} catch { /* keep what is known */ }
	}, [chatId]);
	const loadRef = useRef(load);
	loadRef.current = load;
	useEffect(() => {
		void load();
		return () => { requestRef.current++; };
	}, [load]);
	useServerEvent("chats-changed", () => void loadRef.current());
	useServerResync(() => void loadRef.current());
	return info && info.chatId === chatId ? info.sheet : null;
}

interface NotesState {
	chatId: string;
	text: string | null;
	error: "missing" | "failed" | null;
}

/** A changed section mounts afresh, so its new text shows at once (the Markdown
 *  renderer settles an update in a later transition); unchanged ones keep their element. */
function contentKey(markdown: string): string {
	let hash = 5381;
	for (let i = 0; i < markdown.length; i++) hash = ((hash * 33) ^ markdown.charCodeAt(i)) | 0;
	return `${markdown.length}.${hash >>> 0}`;
}

const NotesSection = memo(function NotesSection({ section }: { section: ExamNotesSection }) {
	return (
		<section data-notes-section={section.id} className="[content-visibility:auto] [contain-intrinsic-size:auto_200px]">
			<MessageResponse>{section.markdown}</MessageResponse>
		</section>
	);
});

/** Plan 052: the learner's exam notes file, read-only, with real formulas. */
export function ExamNotesView({ chatId, fileName, visible, onRender }: ExamNotesViewProps) {
	const [notes, setNotes] = useState<NotesState | null>(null);
	const requestRef = useRef(0);
	const notesRef = useRef(notes);
	notesRef.current = notes;
	const scrollRef = useRef<HTMLDivElement>(null);
	const visibleRef = useRef(visible);
	visibleRef.current = visible;
	const onRenderRef = useRef(onRender);
	onRenderRef.current = onRender;

	const load = useCallback(async () => {
		const id = ++requestRef.current;
		let next: { text: string | null; error: "missing" | "failed" | null };
		try {
			const response = await fetch(sheetUrl(chatId, true));
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const body = (await response.json()) as { text?: unknown; readError?: unknown };
			if (typeof body.text === "string") next = { text: body.text, error: null };
			else if (body.readError === "missing") next = { text: null, error: "missing" };
			else next = { text: null, error: "failed" };
		} catch {
			next = { text: null, error: "failed" };
		}
		if (id !== requestRef.current) return;
		const prev = notesRef.current && notesRef.current.chatId === chatId ? notesRef.current : null;
		// A failed refresh keeps the text already shown.
		if (next.error === "failed" && typeof prev?.text === "string") return;
		if (prev && prev.text === next.text && prev.error === next.error) return;
		setNotes({ chatId, ...next });
	}, [chatId]);
	const loadRef = useRef(load);
	loadRef.current = load;

	useEffect(() => {
		if (!visible) return;
		void load();
		return () => { requestRef.current++; };
	}, [load, visible]);
	useServerEvent("chats-changed", () => { if (visibleRef.current) void loadRef.current(); });
	useServerResync(() => { if (visibleRef.current) void loadRef.current(); });
	useEffect(() => {
		const onFocus = () => { if (visibleRef.current) void loadRef.current(); };
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);

	const current = notes && notes.chatId === chatId ? notes : null;
	useEffect(() => { onRenderRef.current?.(); }, [current]);

	const sections = useMemo(() => (current?.text ? examNotesSections(current.text) : []), [current?.text]);
	const topics = sections.filter((section) => section.heading !== undefined);
	const openFile = typeof window !== "undefined" ? window.lh?.openFormulaFile : undefined;

	let message: string | null = null;
	if (current?.error === "missing") message = FILE_MISSING;
	else if (current?.error === "failed") message = NOT_READ;
	else if (current && sections.length === 0) message = NOTHING_COLLECTED;

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="exam-notes">
			<div className="flex items-center gap-1.5 font-ui text-xs text-muted-foreground">
				<span className="min-w-0 flex-1 truncate" title={fileName}>{fileName}</span>
				{openFile && (
					<button type="button" className="shrink-0 rounded-md px-1.5 py-0.5 hover:bg-accent hover:text-foreground" onClick={() => { void openFile(chatId); }}>
						Open file
					</button>
				)}
			</div>
			{topics.length > 0 && (
				<select aria-label="Jump to topic" defaultValue="" className="w-full rounded-md border bg-background px-1.5 py-1 font-ui text-xs"
					onChange={(event) => {
						const id = event.target.value;						event.target.value = "";
						if (!id) return;
						const target = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>("[data-notes-section]") ?? [])
							.find((element) => element.getAttribute("data-notes-section") === id);
						target?.scrollIntoView?.({ block: "start" });
					}}>
					<option value="">Jump to topic</option>
					{topics.map((section) => (
						<option key={section.id} value={section.id}>{section.level === 3 ? "   " : ""}{section.heading}</option>
					))}
				</select>
			)}
			<div ref={scrollRef} data-notes-scroll="" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto font-prose text-sm">
				{message !== null ? <p className="text-sm text-muted-foreground">{message}</p>
					: sections.map((section) => <NotesSection key={`${section.id}:${contentKey(section.markdown)}`} section={section} />)}
			</div>
		</div>
	);
}
