"use client";

import { useEffect, useRef, type RefObject } from "react";

export interface UseAutoDrawEarlierOptions {
	scrollerRef: RefObject<HTMLElement | null> | null | undefined;
	dividerRef: RefObject<HTMLElement | null>;
	enabled: boolean;
	onDraw: () => void;
}

/** A scrollbar drag is a scroll that lowers scrollTop this soon after a pointerdown on the scroller. */
const DRAG_WINDOW_MS = 1000;

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

function isEditable(el: Element | null | undefined): boolean {
	if (!el) return false;
	const tag = el.tagName;
	if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
	const attr = el.getAttribute?.("contenteditable");
	return attr !== null && attr !== undefined && attr !== "false";
}

/** Plan 047 part 2: the learner's own upward scroll that brings the earlier-history divider into
 *  view calls `onDraw` once; it fires again only after `enabled` goes false then true, or the
 *  divider element changes. Programmatic scrolls are not intent and never draw. */
export function useAutoDrawEarlier(options: UseAutoDrawEarlierOptions): void {
	const live = useRef(options);
	live.current = options;
	const fired = useRef(false);
	const lastEnabled = useRef(options.enabled);
	const lastDivider = useRef<HTMLElement | null>(null);
	const attached = useRef<{ scroller: HTMLElement; detach: () => void } | null>(null);

	// Every render: re-arm on the signals, and (re)attach when the scroller element changed.
	useEffect(() => {
		const { enabled, dividerRef, scrollerRef } = live.current;
		if (!enabled || !lastEnabled.current) fired.current = false;
		lastEnabled.current = enabled;
		const divider = dividerRef.current;
		if (divider !== lastDivider.current) {
			lastDivider.current = divider;
			fired.current = false;
		}

		const scroller = scrollerRef?.current ?? null;
		if (attached.current && attached.current.scroller === scroller) return;
		attached.current?.detach();
		attached.current = null;
		if (!scroller) return;

		const tryDraw = () => {
			const { enabled: on, dividerRef: dRef, onDraw } = live.current;
			if (!on || fired.current) return;
			const el = dRef.current;
			if (!el) return;
			const d = el.getBoundingClientRect();
			const s = scroller.getBoundingClientRect();
			if (!(d.bottom >= s.top && d.top <= s.bottom)) return;
			fired.current = true;
			onDraw();
		};

		let touchY: number | null = null;
		let lastTop = scroller.scrollTop;
		let pointerAt = -Infinity;
		const onWheel = (e: Event) => {
			if ((e as WheelEvent).deltaY < 0) tryDraw();
		};
		const onTouchStart = (e: Event) => {
			touchY = (e as TouchEvent).touches?.[0]?.clientY ?? null;
		};
		const onTouchMove = (e: Event) => {
			const y = (e as TouchEvent).touches?.[0]?.clientY;
			if (y === undefined) return;
			const prev = touchY;
			touchY = y;
			if (prev !== null && y > prev) tryDraw();
		};
		const onKeyDown = (e: Event) => {
			const k = e as KeyboardEvent;
			const up = UP_KEYS.has(k.key) || (k.key === " " && k.shiftKey);
			if (!up) return;
			const target = k.target as Element | null;
			const active = scroller.ownerDocument?.activeElement ?? null;
			if (isEditable(target) || isEditable(active)) return;
			tryDraw();
		};
		const onPointerDown = (e: Event) => {
			if (e.target === scroller) pointerAt = Date.now();
		};
		const onScroll = () => {
			const top = scroller.scrollTop;
			const lowered = top < lastTop;
			lastTop = top;
			if (lowered && Date.now() - pointerAt <= DRAG_WINDOW_MS) tryDraw();
		};
		const doc = scroller.ownerDocument;
		scroller.addEventListener("wheel", onWheel, { passive: true });
		scroller.addEventListener("touchstart", onTouchStart, { passive: true });
		scroller.addEventListener("touchmove", onTouchMove, { passive: true });
		scroller.addEventListener("pointerdown", onPointerDown);
		scroller.addEventListener("scroll", onScroll, { passive: true });
		doc.addEventListener("keydown", onKeyDown);
		attached.current = {
			scroller,
			detach: () => {
				scroller.removeEventListener("wheel", onWheel);
				scroller.removeEventListener("touchstart", onTouchStart);
				scroller.removeEventListener("touchmove", onTouchMove);
				scroller.removeEventListener("pointerdown", onPointerDown);
				scroller.removeEventListener("scroll", onScroll);
				doc.removeEventListener("keydown", onKeyDown);
			},
		};
	});

	useEffect(
		() => () => {
			attached.current?.detach();
			attached.current = null;
		},
		[],
	);
}
