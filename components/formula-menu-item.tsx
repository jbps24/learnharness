"use client";

import { useEffect, useState } from "react";
import { CheckIcon } from "lucide-react";
import type { ChatSummary } from "@/src/core";

const ROW_CLASS = "flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent";

/** The chat menu's "Collect formulas" row (plan 049 part 4): turns the formula sheet on or off and picks its file. */
export function FormulaMenuItem({ chat, onClose, onRefresh }: {
	chat: Pick<ChatSummary, "id" | "kind" | "formulaSheet">;
	onClose: () => void;
	onRefresh: () => void;
}) {
	const [available, setAvailable] = useState(false);
	const [open, setOpen] = useState(false);
	useEffect(() => { setAvailable(typeof window.lh?.chooseFormulaFile === "function"); }, []);
	if (!available || chat.kind === "practice") return null;

	const sheet = chat.formulaSheet;
	const on = sheet?.enabled === true;
	const missing = on && sheet?.error === "missing";

	async function put(body: Record<string, unknown>) {
		try {
			const res = await fetch(`/api/chats/${chat.id}/formula-sheet`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) {
				const data = await res.json().catch(() => null) as { error?: string } | null;
				window.alert(data?.error ?? "Could not update the formula sheet.");
				return;
			}
			onRefresh();
		} catch {
			window.alert("Could not update the formula sheet.");
		}
	}

	async function choose(mode: "new" | "existing") {
		onClose();
		let path: string | null | undefined;
		try {
			path = await window.lh?.chooseFormulaFile?.(mode);
		} catch {
			window.alert("The file dialog could not be opened.");
			return;
		}
		if (!path) return;
		await put(mode === "new" ? { enabled: true, path, create: true } : { enabled: true, path });
	}

	function turnOff() {
		onClose();
		void put({ enabled: false });
	}

	return (
		<>
			<button
				type="button"
				role="menuitemcheckbox"
				aria-checked={on}
				data-testid="ctx-formulas"
				onClick={() => { if (on && !missing) turnOff(); else setOpen(true); }}
				className={ROW_CLASS}
			>
				<span className="flex min-w-0 flex-col">
					<span className="flex items-center gap-1.5">
						{on && <CheckIcon className="size-3 shrink-0" />}
						Collect exam notes
					</span>
					{on && sheet?.fileName && <span className="truncate text-[11px] text-muted-foreground">{sheet.fileName}</span>}
					{on && sheet?.error === "failed" && <span className="text-[11px] text-muted-foreground">Last update failed</span>}
					{missing && <span className="text-[11px] text-muted-foreground">File not found</span>}
				</span>
			</button>
			{open && (!on || missing) && (
				<>
					{!on && sheet?.fileName && (
						<button type="button" data-testid="ctx-formulas-continue" className={ROW_CLASS}
							onClick={() => { onClose(); void put({ enabled: true }); }}>
							Continue with {sheet.fileName}
						</button>
					)}
					<button type="button" data-testid="ctx-formulas-new" className={ROW_CLASS} onClick={() => void choose("new")}>New file…</button>
					<button type="button" data-testid="ctx-formulas-existing" className={ROW_CLASS} onClick={() => void choose("existing")}>Existing file…</button>
					{missing && <button type="button" data-testid="ctx-formulas-off" className={ROW_CLASS} onClick={turnOff}>Turn off</button>}
				</>
			)}
		</>
	);
}
