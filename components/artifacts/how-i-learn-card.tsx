"use client";

import { useState } from "react";
import { HowILearnDialog } from "@/components/how-i-learn-dialog";

interface HowILearnDetails {
	action?: string;
	id?: string;
	text?: string;
	previous?: string;
}

/** The chat note for a how_i_learn change (plan 059 part 3), with an Edit button opening the list. */
export function HowILearnCard({ part }: { part: { output?: unknown; state?: unknown } }) {
	const [open, setOpen] = useState(false);
	const d = (part.output && typeof part.output === "object" ? part.output : {}) as HowILearnDetails;
	const note = d.action === "add" && typeof d.text === "string" ? `How I learn: added “${d.text}”`
		: d.action === "change" && typeof d.text === "string" && typeof d.previous === "string"
			? `How I learn: changed “${d.previous}” → “${d.text}”`
			: d.action === "remove" && typeof d.previous === "string" ? `How I learn: removed “${d.previous}”`
				: null;
	if (!note || part.state === "output-error") return null;
	return (
		<div data-testid="how-i-learn-card" className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
			<span className="min-w-0 break-words">{note}</span>
			<button type="button" onClick={() => setOpen(true)}
				className="shrink-0 rounded-sm px-2 py-1 transition-colors hover:text-foreground">
				Edit
			</button>
			<HowILearnDialog open={open} onClose={() => setOpen(false)} />
		</div>
	);
}
