"use client";

import { createContext } from "react";
import { isSubagentFailure, type JobRecord, type LhViewMessage, type LhViewPart, type SubagentArtifactData, type VisualResult } from "@/src/core";

/** One figure the dispatch card shows. `messageId` is the steer record that
 *  holds the invert switch; it is absent until the steer is in the transcript. */
export interface FigureAtDispatch {
	messageId?: string;
	inverted: boolean;
}

/** The figures shown at their dispatch cards, by toolCallId: the dispatch
 *  card reads the switch state, the steer card drops its second copy. */
export const FiguresAtDispatchContext = createContext<Map<string, FigureAtDispatch>>(new Map());

/** Whether a visual job holds a figure the dispatch card can show. */
export function hasFigure(job: JobRecord): boolean {
	return job.status === "done" && job.result !== undefined && !isSubagentFailure("visual", job.result as VisualResult);
}

/** Pure: the drawn `tool-visual` parts whose job holds a figure. */
export function buildFiguresAtDispatch(
	messages: readonly LhViewMessage[],
	jobs: readonly JobRecord[],
	isDrawn: (part: LhViewPart) => boolean,
): Map<string, FigureAtDispatch> {
	const byId = new Map(messages.map((m) => [m.id, m]));
	const figures = new Map<string, FigureAtDispatch>();
	for (const message of messages) {
		for (const part of message.parts) {
			if (part.type !== "tool-visual" || part.state !== "output-available" || !isDrawn(part)) continue;
			const job = jobs.find((j) => j.toolCallId === part.toolCallId);
			if (!job || !hasFigure(job)) continue;
			const steerId = `steer_${job.id}`;
			const artifact = byId.get(steerId)?.parts.find((p) => p.type === "data-subagent-artifact");
			const data = artifact?.data as SubagentArtifactData | undefined;
			figures.set(job.toolCallId, data
				? { messageId: steerId, inverted: data.ui?.inverted ?? false }
				: { inverted: false });
		}
	}
	return figures;
}
