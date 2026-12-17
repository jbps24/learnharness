import { useEffect, useRef } from "react";
import type { LhMessage } from "@/src/core";

export const READING_TOP_GAP = 16;
export const MAX_POLL_FRAMES = 30;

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
	/** Puts the row READING_TOP_GAP below the top; the answer move passes "smooth". */
	landOnAnswerStart: (messageId: string, behavior?: ScrollBehavior) => boolean;
}

// The armed move of a turn (plan 061): the view stays put when a turn starts
// (stopScroll, whether or not it sat at the bottom), the assistant ids drawn
// at that moment are remembered, then the first new assistant message's first
// row is moved to the top with one smooth scroll once it is drawn. It outlives
// the turn's end (an answer that arrives in one piece, plan 032) and is
// cleared only by firing or by a new turn arming a fresh one.
export function useTurnStop(options: TurnStopOptions): void {
	const { turnRunning, nativeMessages } = options;
	const live = useRef(options);
	live.current = options;
	const stopRef = useRef<{ known: Set<string>; remainingFrames: number } | null>(null);
	const frameRef = useRef<number | null>(null);

	useEffect(() => {
		if (!turnRunning) return;
		if (frameRef.current !== null) { cancelAnimationFrame(frameRef.current); frameRef.current = null; }
		const known = new Set(live.current.nativeMessages.filter((m) => m.role === "assistant").map((m) => m.id));
		stopRef.current = { known, remainingFrames: 0 };
		live.current.scrollContextRef.current?.stopScroll(); // the view stays put on send
	}, [turnRunning]);

	useEffect(() => {
		const stop = stopRef.current;
		if (!stop) return;
		// Checked again on every record change: a local id is replaced by the record's copy.
		if (!nativeMessages.some((m) => m.role === "assistant" && !stop.known.has(m.id))) return;
		stop.remainingFrames = MAX_POLL_FRAMES;
		if (frameRef.current !== null) return;
		const tick = () => {
			frameRef.current = null;
			const armed = stopRef.current;
			const { nativeMessages: messages, scrollContextRef, answerRowOf, landOnAnswerStart } = live.current;
			const context = scrollContextRef.current;
			if (!armed || !context?.scrollRef.current) return;
			// Always, also when the learner scrolled during the wait.
			const target = messages.find((m) => m.role === "assistant" && !armed.known.has(m.id) && answerRowOf(m.id) !== null);
			if (target && landOnAnswerStart(target.id, "smooth")) {
				stopRef.current = null;
				return;
			}
			armed.remainingFrames -= 1;
			if (armed.remainingFrames > 0) frameRef.current = requestAnimationFrame(tick);
		};
		frameRef.current = requestAnimationFrame(tick);
	}, [nativeMessages, turnRunning]);

	useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current); }, []);
}
