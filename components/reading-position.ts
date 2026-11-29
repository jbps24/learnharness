import { useEffect, useRef } from "react";
import type { LhMessage } from "@/src/core";

export const READING_TOP_GAP = 16;

export interface TurnStopScrollContext {
	scrollRef: { current: HTMLElement | null };
	isAtBottom: boolean;
	stopScroll: () => void;
}

export interface TurnStopOptions {
	turnRunning: boolean;
	nativeMessages: readonly LhMessage[];
	scrollContextRef: { current: TurnStopScrollContext | null };
	answerRowOf: (messageId: string) => HTMLElement | null;
	landOnAnswerStart: (messageId: string) => boolean;
	topGap?: number;
}

// The armed stop of a turn (plan 029, 032): the assistant ids drawn when the
// turn began, then the id of its first new assistant message. It outlives the
// turn's end (an answer that arrives in one piece is still being followed) and
// is cleared only by firing, the learner scrolling, the follow resting at the
// bottom short of the stop point, or a new turn arming a fresh one.
export function useTurnStop(options: TurnStopOptions): void {
	const { turnRunning, nativeMessages } = options;
	const live = useRef(options);
	live.current = options;
	const stopRef = useRef<{ known: Set<string>; rowId: string | null } | null>(null);
	const frameRef = useRef<number | null>(null);

	useEffect(() => {
		if (!turnRunning) return;
		if (frameRef.current !== null) { cancelAnimationFrame(frameRef.current); frameRef.current = null; }
		if (!live.current.scrollContextRef.current?.isAtBottom) { stopRef.current = null; return; } // not following: nothing moves
		const known = new Set(live.current.nativeMessages.filter((m) => m.role === "assistant").map((m) => m.id));
		stopRef.current = { known, rowId: null };
	}, [turnRunning]);

	useEffect(() => {
		const stop = stopRef.current;
		if (!stop) return;
		// Found again on every record change: a local id is replaced by the record's copy.
		stop.rowId = nativeMessages.find((m) => m.role === "assistant" && !stop.known.has(m.id))?.id ?? null;
		if (!stop.rowId || frameRef.current !== null) return;
		const tick = () => {
			frameRef.current = null;
			const armed = stopRef.current;
			const { scrollContextRef, answerRowOf, landOnAnswerStart, topGap = READING_TOP_GAP } = live.current;
			const context = scrollContextRef.current;
			const scroller = context?.scrollRef.current;
			if (!armed?.rowId || !context || !scroller) return;
			if (!context.isAtBottom) { stopRef.current = null; return; } // the learner's position wins
			const row = answerRowOf(armed.rowId);
			if (row) {
				const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
				if (top <= topGap) {
					stopRef.current = null;
					// The follow overshot within one frame: put the row back at the gap.
					if (top < topGap - READING_TOP_GAP && landOnAnswerStart(armed.rowId)) return;
					context.stopScroll();
					window.dispatchEvent(new CustomEvent("lh:reading-position-rest"));
					return;
				}
				if (!live.current.turnRunning && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) {
					stopRef.current = null; // at rest at the bottom: the answer is shorter than the space above it
					return;
				}
			}
			frameRef.current = requestAnimationFrame(tick);
		};
		frameRef.current = requestAnimationFrame(tick);
	}, [nativeMessages, turnRunning]);

	useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current); }, []);
}
