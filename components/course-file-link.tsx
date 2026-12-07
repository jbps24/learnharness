"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ExtraProps } from "streamdown";
import { MarkdownDisplayOnlyContext } from "@/components/md-blocks";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { listedFilePath } from "@/src/core";

export interface CourseFileLinksContextValue {
	chatId: string;
	files: readonly string[];
	markLinkSeen: () => void;
}

export const CourseFileLinksContext = createContext<CourseFileLinksContextValue | null>(null);

/** Plan 050: knows the chat's course files for `file://` links in its text. Loads them once, when the
 *  first file link is on the page, and again on a change event or a resync; a failed load leaves the links plain. */
export function CourseFileLinksProvider({ chatId, children }: { chatId: string; children: ReactNode }) {
	const [files, setFiles] = useState<readonly string[]>([]);
	const seenRef = useRef(false);
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;

	const load = useCallback(async () => {
		try {
			const res = await fetch(`/api/chats/${chatId}/course`);
			if (!res.ok || chatIdRef.current !== chatId) return;
			const body = (await res.json()) as { material?: { files?: { path: string }[] } | null };
			if (chatIdRef.current !== chatId) return;
			setFiles((body.material?.files ?? []).map((f) => f.path));
		} catch {
			/* the links stay as they were (plain text when never loaded) */
		}
	}, [chatId]);
	const loadRef = useRef(load);
	loadRef.current = load;

	const markLinkSeen = useCallback(() => {
		if (seenRef.current) return;
		seenRef.current = true;
		void loadRef.current();
	}, []);

	const firstChatRef = useRef(chatId);
	useEffect(() => {
		if (firstChatRef.current === chatId) return;
		firstChatRef.current = chatId;
		setFiles([]);
		if (seenRef.current) void loadRef.current();
	}, [chatId]);

	useServerEvent("course-material-changed", (payload) => {
		if (seenRef.current && payload.chatId === chatId) void loadRef.current();
	});
	useServerResync(() => {
		if (seenRef.current) void loadRef.current();
	});

	const value = useMemo(() => ({ chatId, files, markLinkSeen }), [chatId, files, markLinkSeen]);
	return <CourseFileLinksContext.Provider value={value}>{children}</CourseFileLinksContext.Provider>;
}

export function CourseFileLink({ path, children }: { path?: string; children?: ReactNode } & ExtraProps) {
	const ctx = useContext(CourseFileLinksContext);
	const displayOnly = useContext(MarkdownDisplayOnlyContext);
	const bridge = typeof window === "undefined" ? undefined : window.lh?.openCourseFile;
	const wanted = typeof path === "string" ? path : "";
	const candidate = ctx !== null && !displayOnly && bridge !== undefined && wanted !== "";
	const markLinkSeen = ctx?.markLinkSeen;
	useEffect(() => {
		if (candidate) markLinkSeen?.();
	}, [candidate, markLinkSeen]);

	if (!candidate || !ctx || !bridge) return <>{children}</>;
	const listed = listedFilePath(wanted, ctx.files);
	if (listed === null) return <>{children}</>;
	return (
		<button
			type="button"
			title={listed}
			className="inline text-left font-medium text-primary underline"
			onClick={() => {
				void bridge(ctx.chatId, listed);
			}}
		>
			{children}
		</button>
	);
}
