"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent } from "@/components/server-events";
import type { HowILearn } from "@/src/core";

export const HOW_I_LEARN_HINT = "Applies to all your chats. A chat's Exam focus wins where they disagree.";
const LOAD_FAILED_TEXT = "Couldn't reach the app. Try again.";

interface Row {
	key: number;
	id?: string;
	text: string;
}

/** Loads the list, for the dialog and for the sidebar panel. */
export async function fetchHowILearn(): Promise<HowILearn | null> {
	try {
		const res = await fetch("/api/how-i-learn");
		if (!res.ok) return null;
		const body = (await res.json()) as Partial<HowILearn> | null;
		if (!body || typeof body !== "object" || !Array.isArray(body.entries)) return null;
		return body as HowILearn;
	} catch {
		return null;
	}
}

/** The How I learn list editor (plan 059 part 3): add, change, delete, reorder; Save sends the loaded revision. */
export function HowILearnDialog({ open, onClose, chatSwitch }: {
	open: boolean;
	onClose: () => void;
	chatSwitch?: { on: boolean; onToggle: () => void };
}) {
	const [rows, setRows] = useState<Row[]>([]);
	const [revision, setRevision] = useState(0);
	const [loaded, setLoaded] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const dirtyRef = useRef(false);
	const nextKey = useRef(0);
	const openTokenRef = useRef(0);

	const load = useCallback(async (token: number) => {
		const profile = await fetchHowILearn();
		if (openTokenRef.current !== token) return;
		if (!profile) {
			setLoaded(false);
			setError(LOAD_FAILED_TEXT);
			return;
		}
		if (dirtyRef.current) return;
		setRows(profile.entries.map((e) => ({ key: nextKey.current++, id: e.id, text: e.text })));
		setRevision(profile.revision);
		setLoaded(true);
		setError(null);
	}, []);

	useEffect(() => {
		openTokenRef.current += 1;
		if (!open) {
			setLoaded(false);
			return;
		}
		dirtyRef.current = false;
		setLoaded(false);
		setError(null);
		void load(openTokenRef.current);
	}, [open, load]);

	useEffect(() => () => {
		openTokenRef.current += 1;
	}, []);

	useServerEvent("how-i-learn-changed", () => {
		if (open && !dirtyRef.current) void load(openTokenRef.current);
	});

	if (!open) return null;

	const edit = (update: (current: Row[]) => Row[]) => {
		dirtyRef.current = true;
		setRows(update);
	};
	const setText = (key: number, text: string) => edit((current) => current.map((r) => (r.key === key ? { ...r, text } : r)));
	const move = (index: number, by: -1 | 1) => edit((current) => {
		const target = index + by;
		if (target < 0 || target >= current.length) return current;
		const next = [...current];
		[next[index], next[target]] = [next[target]!, next[index]!];
		return next;
	});

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const res = await fetch("/api/how-i-learn", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					revision,
					entries: rows.map((r) => (r.id ? { id: r.id, text: r.text } : { text: r.text })),
				}),
			});
			if (res.ok) {
				dirtyRef.current = false;
				onClose();
				return;
			}
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			setError(body?.error || LOAD_FAILED_TEXT);
		} catch {
			setError(LOAD_FAILED_TEXT);
		} finally {
			setSaving(false);
		}
	};

	const buttonClass = "rounded-sm px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50";
	const frame = (
		<div aria-labelledby="how-i-learn-title"
			className="flex max-h-[80vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-5 shadow-lg">
			<h2 id="how-i-learn-title" className="text-base font-semibold">How I learn</h2>
			{chatSwitch && (
				<button type="button" role="switch" aria-checked={chatSwitch.on} aria-label="Use in this chat"
					onClick={chatSwitch.onToggle}
					className="self-start text-xs text-muted-foreground hover:text-foreground">
					{chatSwitch.on ? "✓ " : ""}Use in this chat
				</button>
			)}
			<p className="text-xs text-muted-foreground">{HOW_I_LEARN_HINT}</p>
			{loaded && rows.length === 0 && (
				<p className="text-xs text-muted-foreground">Nothing yet. The teacher adds what it learns about how you like to learn, or add your own.</p>
			)}
			<ul className="space-y-2">
				{rows.map((row, index) => (
					<li key={row.key} className="flex items-center gap-1">
						<input type="text" value={row.text} aria-label={`Entry ${index + 1}`}
							onChange={(e) => setText(row.key, e.target.value)}
							// React skips onChange for `input` events on DOMs without `oninput` (test DOMs).
							onInput={(e) => setText(row.key, e.currentTarget.value)}
							className="min-w-0 flex-1 rounded-md border bg-background p-1.5 text-sm" />
						<button type="button" onClick={() => move(index, -1)} className={buttonClass}>Move up</button>
						<button type="button" onClick={() => move(index, 1)} className={buttonClass}>Move down</button>
						<button type="button" onClick={() => edit((current) => current.filter((r) => r.key !== row.key))}
							className={buttonClass}>Delete</button>
					</li>
				))}
			</ul>
			<div>
				<button type="button" onClick={() => edit((current) => [...current, { key: nextKey.current++, text: "" }])}
					className={buttonClass}>Add</button>
			</div>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex justify-end gap-2">
				<button type="button" onClick={onClose} className={buttonClass}>Cancel</button>
				<button type="button" onClick={() => void save()} disabled={saving} className={buttonClass}>Save</button>
			</div>
		</div>
	);
	return (
		<HostDialog open frame={frame} onClose={() => { onClose(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>
			{frame.props.children}
		</HostDialog>
	);
}
