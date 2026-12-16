"use client";

import { DispatchCard, showsToolDispatch } from "@/components/artifacts/dispatch-card";
import type { ArtifactPartProps } from "@/src/core";

export { svgNaturalWidth, VisualOutputCard } from "@/components/artifacts/visual-output-card";

/**
 * Visual artifact card (W6 → ack protocol): the tool part's output is the
 * dispatch ack, so the tool-call box is the DispatchCard (live status via
 * the chat view's jobs feed). Once the job is done with an SVG, the
 * DispatchCard renders it via VisualOutputCard; the steer card (sub-agent
 * result delivery) renders it only when the dispatch card does not show it.
 *
 * Both display modes use an SVG image document: generated markup and its
 * styles never join the app's DOM. Downloads still contain the original SVG.
 */

export function VisualCard({ part }: ArtifactPartProps) {
	if (!showsToolDispatch(part)) return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="visual" />;
}
