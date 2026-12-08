"use client";

import type { SideChatThread } from "@/src/core";

export interface SideThreadListProps {
	threads: readonly SideChatThread[];
	/** Lesson steps that still exist; threads anchored elsewhere are left out. Absent: all. */
	validSegmentIds?: ReadonlySet<string>;
	currentThreadId?: string | null;
	onSelect: (thread: SideChatThread) => void;
}

function newestAt(thread: SideChatThread): number {
	let newest = 0;
	for (const message of thread.messages) {
		const at = Date.parse(message.at);
		if (Number.isFinite(at) && at > newest) newest = at;
	}
	return newest;
}

/** Plan 052: all earlier side conversations of the session, newest message first. */
export function SideThreadList({ threads, validSegmentIds, currentThreadId, onSelect }: SideThreadListProps) {
	const rows = threads
		.filter((thread) => thread.messages.length > 0 && (!validSegmentIds || validSegmentIds.has(thread.anchor.messageId)))
		.map((thread, index) => ({ thread, index, at: newestAt(thread) }))
		.sort((a, b) => b.at - a.at || a.index - b.index);
	if (rows.length === 0) return <p className="px-1 py-2 font-ui text-xs text-muted-foreground">No side conversations yet.</p>;
	return (
		<ul className="flex flex-col gap-1" data-testid="side-thread-list">
			{rows.map(({ thread }) => {
				const first = thread.messages.find((message) => message.role === "user")?.text ?? thread.messages[0]!.text;
				const current = thread.id === currentThreadId;
				return (
					<li key={thread.id}>
						<button type="button" aria-current={current ? "true" : undefined} title={first} onClick={() => onSelect(thread)}
							className={`block w-full truncate rounded-md px-2 py-1.5 text-left font-prose text-sm hover:bg-accent ${current ? "bg-accent font-medium" : ""}`}>
							{first}
						</button>
					</li>
				);
			})}
		</ul>
	);
}
