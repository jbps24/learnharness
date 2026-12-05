"use client";

import type { ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";

/** The sidebar's collapsible Archive section (plan 040): one flat list of
 *  archived sessions at the bottom of the session list. Renders nothing
 *  when there are none. */
export function SidebarArchive({ count, open, onToggle, children }: {
	count: number;
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	if (count === 0) return null;
	return (
		<div data-testid="sidebar-archive" className="border-t border-border/50">
			<button
				type="button"
				aria-expanded={open}
				onClick={onToggle}
				className="flex w-full items-center gap-1.5 px-4 py-1.5 text-left text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
			>
				{open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
				<span>Archive</span>
				<span className="ml-auto tabular-nums">{count}</span>
			</button>
			{open && <div data-testid="sidebar-archive-rows">{children}</div>}
		</div>
	);
}
