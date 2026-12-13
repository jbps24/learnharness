"use client";

import React, { useEffect, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";

const REACH_ERROR_TEXT = "Couldn't reach the app. Try again.";
const PLACEHOLDER = 'What does your examiner focus on? E.g. "Oral exam; every question starts from a block diagram: draw it and explain each block."';

export interface ExamFocusDialogProps {
	open: boolean;
	chatId: string;
	focus: string;
	onClose: () => void;
}

/** The Exam focus editor (plan 060): the text is stored only on Save; Cancel and Esc drop the edit. */
export function ExamFocusDialog({ open, chatId, focus, onClose }: ExamFocusDialogProps) {
	const [draft, setDraft] = useState(focus);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const dirtyRef = useRef(false);
	const focusRef = useRef(focus);
	focusRef.current = focus;
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;
	const openTokenRef = useRef(0);

	useEffect(() => {
		openTokenRef.current += 1;
		if (!open) return;
		dirtyRef.current = false;
		setDraft(focusRef.current);
		setError(null);
		setSaving(false);
	}, [open, chatId]);

	useEffect(() => () => {
		openTokenRef.current += 1;
	}, []);

	useEffect(() => {
		if (open && !dirtyRef.current) setDraft(focus);
	}, [open, focus]);

	if (!open) return null;

	const close = () => {
		openTokenRef.current += 1;
		onClose();
	};

	const save = async () => {
		const requestChatId = chatId;
		const requestToken = ++openTokenRef.current;
		const isCurrent = () => openTokenRef.current === requestToken && chatIdRef.current === requestChatId;
		setSaving(true);
		setError(null);
		try {
			const res = await fetch(`/api/chats/${requestChatId}/course`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ examFocus: draft }),
			});
			if (!isCurrent()) return;
			if (res.ok) {
				dirtyRef.current = false;
				onClose();
				return;
			}
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			if (!isCurrent()) return;
			setError(body?.error || REACH_ERROR_TEXT);
		} catch {
			if (!isCurrent()) return;
			setError(REACH_ERROR_TEXT);
		} finally {
			if (isCurrent()) setSaving(false);
		}
	};

	const buttonClass = "rounded-sm px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50";
	const frame = (
		<div aria-labelledby="exam-focus-title"
			className="flex max-h-[80vh] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-5 shadow-lg">
			<h2 id="exam-focus-title" className="text-base font-semibold">Exam focus</h2>
			<textarea value={draft} rows={6} placeholder={PLACEHOLDER} aria-label="Exam focus"
				onChange={(e) => {
					dirtyRef.current = true;
					setDraft(e.target.value);
				}}
				className="w-full resize-y rounded-md border bg-background p-1.5 text-sm" />
			<div className="text-xs text-muted-foreground">{draft.length} / 1500</div>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex justify-end gap-2">
				<button type="button" onClick={close} className={buttonClass}>Cancel</button>
				<button type="button" onClick={() => void save()} disabled={saving} className={buttonClass}>Save</button>
			</div>
		</div>
	);
	return (
		<HostDialog open frame={frame} onClose={() => { close(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>
			{frame.props.children}
		</HostDialog>
	);
}
