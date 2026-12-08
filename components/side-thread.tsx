"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CornerDownLeft, GripVertical, List, MessageCircleQuestion, Mic, Pin, PinOff, Square, X } from "lucide-react";
import { actionForBinding, collectCitations, eventBinding, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, type SideChatThread, type TextSelector, type TutorCitation } from "@/src/core";
import { rmsToMeter, type DictationPhase } from "./dictation";
import { CitationActionsContext } from "./citation-chip";
import { MessageResponse } from "./ai-elements/message";
import { BrailleSpinner } from "./braille-spinner";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { SideThreadList } from "./side-thread-list";
import { fitResizableSideThreadFrame, placeSideThread, resizeSideThread, type SideThreadFrame, type SideThreadResizeEdge, type SideThreadPlacement, type SideThreadViewport } from "./side-thread-float";
import type { SelectionAction } from "./selection-toolbar";
import type { SideThreadAnchor, SideThreadOpenArgs, SideThreadState } from "./use-side-thread";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { parseSidePanelWidth, SIDE_PANEL_DEFAULT_WIDTH, SIDE_PANEL_MIN_WIDTH, sidePanelMaxWidth, sidePanelWidth } from "./side-panel-width";

const SIDE_PANEL_WIDTH_KEY = "lh:side-panel-width";
const SIDE_PANEL_KEY_STEP = 16;

/** Ask always opens the selected teaching segment's ONE conversation. Cite
 * is an independent action that inserts a chip into the main/thinking field. */
export function createSideQuestionActions({ open }: { open: (args: SideThreadOpenArgs) => void }): SelectionAction[] {
	return [{
		id: "side-ask", label: "Ask", ariaLabel: "Ask a side question about this selection", icon: MessageCircleQuestion, visible: () => true,
		disabledLabel: (capture) => capture.selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
		onSelect: (capture) => {
			const { text, start, end, prefix, suffix } = capture.selector;
			open({ anchor: { kind: "range", range: capture.range.cloneRange() }, passage: {
				text, sourceMessageId: capture.messageId, selector: { start, end, prefix, suffix },
			} });
			return true;
		},
	}];
}
export function sideThreadPlaceholder(state: SideThreadState): string {
	return state.pendingPassage ? "Ask about this passage…" : state.messages.length ? "Ask a follow-up…" : "Ask a side question…";
}
export interface SideThreadHandlers {
	dictation?: { phase: DictationPhase; active: boolean; blocked: boolean; error: string | null; levelRef?: { current: number }; toggle: () => void; finish: () => Promise<void> };
	readDraft?: () => string;
	draft?: string;
	onDraftChange?: (text: string) => void;
	onAsk: (question: string, retry?: boolean) => Promise<boolean>;
	onStop: () => void;
	onExpand: () => void;
	onFloat: () => void;
	onClose: () => void;
	onCurrentStep?: () => void;
	threads?: readonly SideChatThread[];
	validSegmentIds?: ReadonlySet<string>;
	onSelectThread?: (thread: SideChatThread) => void;
}
function Passage({ text, chatId, sourceMessageId, selector, citation: savedCitation }: { text: string; chatId?: string; sourceMessageId?: string; selector?: Omit<TextSelector, "text">; citation?: TutorCitation }) {
	const actions = useContext(CitationActionsContext);
	const quote = <blockquote className="line-clamp-3 border-l-2 border-border pl-2 text-xs italic text-muted-foreground">{text}</blockquote>;
	if (!actions?.openSource || (!savedCitation && (!chatId || !sourceMessageId))) return quote;
	const citation: TutorCitation = savedCitation ?? { version: 1, chatId: chatId!, messageId: sourceMessageId!, text,
		...(selector ?? { start: 0, end: text.length, prefix: "", suffix: "" }) };
	return <button type="button" data-testid="side-passage-link" aria-label="Show the quoted tutor text" title="Show in the lesson"
		className="cursor-pointer rounded-sm text-left hover:bg-accent/50" onClick={(event) => actions.openSource!(citation, event.currentTarget)}>{quote}</button>;
}

/** Sample locally: microphone frames must not rerender the chat/composer. */
function SideInputMeter({ levelRef }: { levelRef?: { current: number } }) {
	const [level, setLevel] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setLevel(rmsToMeter(levelRef?.current ?? 0)), 60);
		return () => clearInterval(timer);
	}, [levelRef]);
	return <span data-testid="side-input-meter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}
		className="flex h-4 items-center gap-px text-error">
		{[0.6, 1, 0.6].map((scale, index) => <span key={index} aria-hidden="true" className="w-0.5 rounded-full bg-current transition-[height] duration-75 motion-reduce:transition-none" style={{ height: 2 + 12 * scale * level }} />)}
	</span>;
}

/** #451's companion body, rendering the durable raw messages supplied by
 * #487's service. There is no sharing toggle, generated note, or deletion. */
export function SideThreadBody({ state, chatId, draft, readDraft, dictation, onDraftChange, onAsk, onStop, onExpand, onFloat, onClose, onCurrentStep, onDragStart, threads, validSegmentIds, onSelectThread }: {
	state: SideThreadState; chatId?: string; onDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	// Plan 052: the docked panel's list of all side conversations replaces the conversation.
	const [listOpen, setListOpen] = useState(false);
	const canList = state.mode === "panel" && !!onSelectThread;
	const [question, setQuestion] = useState(draft || state.failedQuestion || "");
	const draftRef = useRef(question);
	const draftWriter = useRef(onDraftChange); draftWriter.current = onDraftChange;
	const changeDraft = (text: string) => { draftRef.current = text; setQuestion(text); draftWriter.current?.(text); };
	useEffect(() => {
		if (state.failedQuestion && !draftRef.current.trim()) {
			draftRef.current = state.failedQuestion; setQuestion(state.failedQuestion); draftWriter.current?.(state.failedQuestion);
		}
	}, [state.failedQuestion]);
	useLayoutEffect(() => {
		if (draft !== undefined && draft !== draftRef.current) { draftRef.current = draft; setQuestion(draft); }
	}, [draft]);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	useEffect(() => { if (isInteractionScopeEligible(inputRef.current, controller)) inputRef.current?.focus({ preventScroll: true }); }, [state.mode, controller]);
	useEffect(() => {
		const scroll = scrollRef.current;
		if (scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 160) scroll.scrollTop = scroll.scrollHeight;
	}, [state.messages, state.streamText]);
	const submit = async () => {
		if (state.answering || !isInteractionScopeEligible(inputRef.current, controller)) return;
		if (dictation?.active) await dictation.finish();
		if (!isInteractionScopeEligible(inputRef.current, controller)) return;
		// A dictation flush updates the saved draft synchronously, before
		// React commits its new prop. Never submit the pre-flush local text.
		const sent = readDraft?.() ?? draftRef.current;
		if (!sent.trim()) return;
		if (await onAsk(sent) && (readDraft?.() ?? draftRef.current) === sent) changeDraft("");
	};
	const last = state.messages.at(-1);
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="side-thread" onKeyDown={(event) => {
				if (!isInteractionScopeEligible(event.currentTarget, controller)) return;
				if (dictation && actionForBinding(eventBinding(event.nativeEvent)) === "toggle-dictation") {
					event.preventDefault(); event.stopPropagation(); dictation.toggle();
				} else if (event.key === "Enter") {
					// This companion owns its controls even when docked. Preserve
					// native button activation, but never submit the main question.
					event.stopPropagation();
				}
			}}>
			<div className={`flex items-center gap-1.5 ${onDragStart ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""}`}
				data-testid="side-thread-header" onPointerDown={onDragStart}>
				{onDragStart && <GripVertical aria-hidden="true" className="-ml-1 size-3.5 text-muted-foreground" />}
				<MessageCircleQuestion aria-hidden="true" className="size-3.5 text-muted-foreground" />
				<span className="flex-1 font-ui text-xs text-muted-foreground">Side question</span>
				{canList && <Button type="button" size="icon-xs" variant="ghost" aria-label="All side conversations" title="All side conversations"
					aria-pressed={listOpen} onClick={() => setListOpen((open) => !open)}><List aria-hidden="true" /></Button>}
				<Button type="button" size="icon-xs" variant="ghost" aria-label={state.mode === "popover" ? "Dock side conversation" : "Float side conversation"}
					title={state.mode === "popover" ? "Pin to side" : "Unpin to float"} onClick={state.mode === "popover" ? onExpand : onFloat}>
					{state.mode === "popover" ? <Pin aria-hidden="true" /> : <PinOff aria-hidden="true" />}
				</Button>
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Close side conversation" title="Close" onClick={onClose}><X aria-hidden="true" /></Button>
			</div>
			{canList && listOpen && <div className="min-h-0 flex-1 overflow-y-auto">
				<SideThreadList threads={threads ?? []} validSegmentIds={validSegmentIds} currentThreadId={state.threadId}
					onSelect={(thread) => { setListOpen(false); onSelectThread?.(thread); }} />
			</div>}
			{!(canList && listOpen) && <>
			<div ref={scrollRef} data-side-scroll="" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto font-prose">
				{state.messages.map((message) => (
					<div key={message.id} data-find-part={`side:${state.threadId}:${message.id}`} data-testid={message.role === "user" ? "side-learner-message" : "side-helper-message"} className={message.role === "user" ? "ml-auto flex w-fit max-w-[70%] flex-col gap-1.5 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]" : "flex flex-col gap-1.5 text-sm"}>
						{message.quotes?.map((quote, index) => <Passage key={index} text={quote} citation={collectCitations(message.quoteCitations?.[index] ?? "")[0]?.citation} />)}
						{message.role === "user" ? <p className="whitespace-pre-wrap font-medium">{message.text}</p> : <MessageResponse>{message.text}</MessageResponse>}
						{message.stopped && <span className="font-ui text-xs text-muted-foreground">Stopped</span>}
						{message.error && <span role="alert" className="text-xs text-destructive">{message.error}</span>}
					</div>
				))}
				{state.answering && <div data-testid="side-streaming-answer" className="text-sm">
					{state.streamText ? <MessageResponse>{state.streamText}</MessageResponse> : <BrailleSpinner label="Answering" />}
				</div>}
				{state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
				{!state.answering && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined)) && (
					<button type="button" className="self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void onAsk("", true)}>Retry answer</button>
				)}
			</div>
			<div className="flex flex-col gap-1.5 font-prose">
				{onCurrentStep && <button type="button" data-testid="side-current-step" className="flex items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={onCurrentStep}>
					Go to current step <ArrowRight aria-hidden="true" className="size-3.5" />
				</button>}
				{state.pendingPassage && <Passage text={state.pendingPassage.text} chatId={chatId} sourceMessageId={state.pendingPassage.sourceMessageId} selector={state.pendingPassage.selector} />}
				{dictation?.error && <p role="alert" className="font-ui text-xs text-destructive">{dictation.error}</p>}
				<div className="flex items-end gap-1.5">
					<div data-testid="side-composer-surface" className="relative min-w-0 flex-1 rounded-[10px] border bg-card focus-within:border-primary/50">
					<Textarea ref={inputRef} aria-label="Side question" data-testid="side-thread-input" className="min-h-9 resize-none border-0 bg-transparent pr-14 font-prose text-sm shadow-none focus-visible:ring-0 dark:bg-transparent" rows={1}
						value={question} maxLength={SIDE_QUESTION_MAX_CHARS} placeholder={sideThreadPlaceholder(state)} onChange={(event) => changeDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || !isInteractionScopeEligible(inputRef.current, controller)) return;
							if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); void submit(); }
							else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
						}} />
					{dictation && <div className="absolute right-1 bottom-1 flex h-7 items-center gap-1">
						{dictation.phase === "recording" && <SideInputMeter levelRef={dictation.levelRef} />}
						<button type="button" data-testid="side-dictation-toggle"
						aria-label={dictation.active ? "Stop side dictation" : "Start side dictation"} aria-pressed={dictation.active}
						title={dictation.error ?? (dictation.active ? "Stop side dictation" : "Dictate side question")}
						disabled={dictation.blocked || dictation.phase === "stopping"} onClick={dictation.toggle}
						className={`flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${dictation.active ? "bg-error/15 text-error" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
						<Mic aria-hidden="true" className="size-3.5" />
					</button></div>}
					</div>
					<button type="button" aria-label={state.answering ? "Stop side answer" : "Send side question"}
						disabled={!state.answering && !question.trim() && !dictation?.active} onClick={state.answering ? onStop : () => void submit()}
						className={`flex size-9 shrink-0 items-center justify-center rounded-[10px] transition-colors ${state.answering ? "bg-secondary text-foreground hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40"}`}>
						{state.answering ? <Square aria-hidden="true" className="size-4" /> : <CornerDownLeft aria-hidden="true" className="size-5" />}
					</button>
				</div>
			</div>
			</>}
		</div>
	);
}

function anchorRect(anchor: SideThreadAnchor, composer: () => HTMLElement | null) {
	if (anchor.kind === "range") {
		const lines = Array.from(anchor.range.getClientRects()).filter((rect) => rect.width || rect.height);
		if (lines.length) return lines.at(-1)!;
	}
	const element = anchor.kind === "element" ? anchor.element : composer()?.closest('[data-testid="composer"]')?.parentElement ?? composer();
	if (element?.isConnected) return element.getBoundingClientRect();
	const x = Math.max(8, window.innerWidth - 440);
	// Plan 052: no DOMRect in a bare DOM (tests); the box only needs its numbers.
	return typeof DOMRect === "function" ? new DOMRect(x, 80, 400, 0)
		: { x, y: 80, left: x, top: 80, right: x + 400, bottom: 80, width: 400, height: 0, toJSON: () => ({}) } as DOMRect;
}

function sideThreadViewport(): SideThreadViewport {
	const viewport: SideThreadViewport = { width: window.innerWidth, height: window.innerHeight };
	const root = document.documentElement;
	if (root.classList.contains("lh-electron") && root.dataset.lhPlatform === "darwin") {
		const css = getComputedStyle(root);
		const zoom = Number.parseFloat(css.getPropertyValue("--lh-zoom")) || 1;
		const width = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-width")) / zoom;
		const height = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-height")) / zoom;
		if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) viewport.trafficLights = { width, height };
	}
	return viewport;
}

const RESIZE_HANDLES: { edge: SideThreadResizeEdge; className: string }[] = [
	{ edge: "n", className: "inset-x-3 top-0 h-2 cursor-ns-resize" },
	{ edge: "s", className: "inset-x-3 bottom-0 h-2 cursor-ns-resize" },
	{ edge: "w", className: "inset-y-3 left-0 w-2 cursor-ew-resize" },
	{ edge: "e", className: "inset-y-3 right-0 w-2 cursor-ew-resize" },
	{ edge: "nw", className: "left-0 top-0 size-3 cursor-nwse-resize" },
	{ edge: "ne", className: "right-0 top-0 size-3 cursor-nesw-resize" },
	{ edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
	{ edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
];

/** Retains #451's anchored placement and draggable header; all eight
 * borders/corners resize the floating window without changing the dock.
 * Render as native session content, not a body portal: whole-session surfaces
 * must cover/inactivate this companion without closing it or losing its draft. */
export function SideThreadPopover({ state, chatId, composer, ...handlers }: { state: SideThreadState; chatId: string; composer: () => HTMLElement | null } & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const boxRef = useRef<HTMLDivElement>(null);
	const [placement, setPlacement] = useState<SideThreadPlacement | null>(null);
	const [frame, setFrame] = useState<SideThreadFrame | null>(null);
	const frameRef = useRef(frame); frameRef.current = frame;
	const stateRef = useRef(state); stateRef.current = state;
	useLayoutEffect(() => {
		let raf = 0;
		const place = () => {
			const box = boxRef.current;
			if (!box) return;
			const viewport = sideThreadViewport();
			const frame = frameRef.current;
			if (frame) {
				const next = fitResizableSideThreadFrame(frame, viewport);
				if (next.x !== frame.x || next.y !== frame.y || next.width !== frame.width || next.height !== frame.height) setFrame(next);
				return;
			}
			const current = stateRef.current;
			const rect = anchorRect(current.anchor, composer);
			const content = box.firstElementChild as HTMLElement | null;
			const scroller = box.querySelector<HTMLElement>("[data-side-scroll]");
			const natural = (content?.scrollHeight ?? 0) + (scroller ? scroller.scrollHeight - scroller.clientHeight : 0);
			setPlacement(placeSideThread({ kind: current.anchor.kind === "composer" ? "composer" : "rect", rect,
				viewport, contentHeight: natural + 26 }));
		};
		const rePlace = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };
		place();
		// Plan 052: a bare DOM (tests) has no MutationObserver; placing once is enough there.
		const observer = typeof MutationObserver === "function" ? new MutationObserver(rePlace) : null;
		if (boxRef.current) observer?.observe(boxRef.current, { childList: true, subtree: true, characterData: true });
		const chromeObserver = typeof MutationObserver === "function" ? new MutationObserver(rePlace) : null;
		chromeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-lh-platform"] });
		window.addEventListener("scroll", rePlace, true); window.addEventListener("resize", rePlace);
		return () => { cancelAnimationFrame(raf); observer?.disconnect(); chromeObserver?.disconnect(); window.removeEventListener("scroll", rePlace, true); window.removeEventListener("resize", rePlace); };
	}, [composer]);
	const placed = placement !== null;
	useEffect(() => {
		if (placed && isInteractionScopeEligible(boxRef.current, controller)) boxRef.current?.querySelector<HTMLElement>('[data-testid="side-thread-input"]')?.focus({ preventScroll: true });
	}, [placed, controller]);
	const track = (event: React.PointerEvent<HTMLElement>, onMove: (event: PointerEvent) => void) => {
		const handle = event.currentTarget; handle.setPointerCapture(event.pointerId);
		const end = () => { handle.removeEventListener("pointermove", onMove); handle.removeEventListener("pointerup", end); handle.removeEventListener("pointercancel", end); };
		handle.addEventListener("pointermove", onMove); handle.addEventListener("pointerup", end); handle.addEventListener("pointercancel", end);
	};
	const currentFrame = (): SideThreadFrame => { const rect = boxRef.current!.getBoundingClientRect(); return frameRef.current ?? { x: rect.left, y: rect.top, width: rect.width, height: rect.height }; };
	const startDrag = (event: React.PointerEvent<HTMLElement>) => {
		if (event.button !== 0 || (event.target as Element).closest("button") || !boxRef.current) return;
		event.preventDefault(); const start = currentFrame();
		const dx = event.clientX - start.x; const dy = event.clientY - start.y; setFrame(start);
		track(event, (move) => setFrame(fitResizableSideThreadFrame({ ...start, x: move.clientX - dx, y: move.clientY - dy }, sideThreadViewport())));
	};
	const startResize = (event: React.PointerEvent<HTMLElement>, edge: SideThreadResizeEdge) => {
		if (event.button !== 0 || !boxRef.current) return;
		event.preventDefault(); const start = currentFrame(); const origin = { x: event.clientX, y: event.clientY }; setFrame(start);
		track(event, (move) => setFrame(resizeSideThread(start, edge, { x: move.clientX - origin.x, y: move.clientY - origin.y }, sideThreadViewport())));
	};
	const style: React.CSSProperties = frame ? { left: frame.x, top: frame.y, width: frame.width, height: frame.height }
		: placement ? { ...placement.style, maxHeight: placement.maxHeight } : { left: 0, top: 0, visibility: "hidden" };
	return <div ref={boxRef} role="dialog" aria-label="Side question" data-testid="side-thread-popover"
		style={{ position: "fixed", zIndex: 60, ...style }} className="lh-no-drag flex flex-col overflow-hidden rounded-xl border bg-background/50 p-3 text-sm shadow-xl backdrop-blur-[18px]">
		<SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} onDragStart={startDrag} />
		{RESIZE_HANDLES.map(({ edge, className }) => <div key={edge} aria-hidden="true" data-side-resize={edge}
			data-testid={edge === "s" ? "side-thread-resize" : `side-thread-resize-${edge}`} className={`absolute touch-none ${className}`}
			onPointerDown={(event) => startResize(event, edge)} />)}
	</div>;
}
export function SideThreadPanel({ children, label = "Side question" }: { children: ReactNode; label?: string }) {
	/* WIDTH (plan 039): px, remembered in localStorage; the row width only
	   limits what is shown, never what is stored. */
	const asideRef = useRef<HTMLElement>(null);
	const [stored, setStored] = useState(SIDE_PANEL_DEFAULT_WIDTH);
	const [rowWidth, setRowWidth] = useState(0);
	const [dragWidth, setDragWidth] = useState<number | null>(null);
	const rowRef = useRef(0);
	const stopDragRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		try { setStored(parseSidePanelWidth(window.localStorage.getItem(SIDE_PANEL_WIDTH_KEY))); } catch { /* storage denied: default */ }
		const parent = asideRef.current?.parentElement;
		let observer: ResizeObserver | null = null;
		if (parent) {
			const measure = () => { rowRef.current = parent.clientWidth; setRowWidth(parent.clientWidth); };
			measure();
			observer = new ResizeObserver(measure);
			observer.observe(parent);
		}
		return () => {
			observer?.disconnect();
			stopDragRef.current?.();
		};
	}, []);
	const width = dragWidth ?? sidePanelWidth(stored, rowWidth);
	const commit = (next: number) => {
		setStored(next);
		try { window.localStorage.setItem(SIDE_PANEL_WIDTH_KEY, String(next)); } catch { /* storage denied */ }
	};
	const reset = () => {
		setStored(SIDE_PANEL_DEFAULT_WIDTH);
		try { window.localStorage.removeItem(SIDE_PANEL_WIDTH_KEY); } catch { /* storage denied */ }
	};
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		stopDragRef.current?.();
		const startX = e.clientX;
		const startWidth = width;
		let latest = startWidth;
		try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
		const onMove = (ev: Event) => {
			latest = sidePanelWidth(startWidth + startX - (ev as PointerEvent).clientX, rowRef.current);
			setDragWidth(latest);
		};
		const stop = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			stopDragRef.current = null;
		};
		const onUp = () => {
			stop();
			setDragWidth(null);
			commit(latest);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
		stopDragRef.current = stop;
	};
	const onHandleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.key === "Home") {
			e.preventDefault();
			reset();
			return;
		}
		if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
		e.preventDefault();
		commit(sidePanelWidth(width + (e.key === "ArrowLeft" ? SIDE_PANEL_KEY_STEP : -SIDE_PANEL_KEY_STEP), rowWidth));
	};
	const max = sidePanelMaxWidth(rowWidth);
	return (
		<aside ref={asideRef} aria-label={label}data-testid="side-thread-panel" style={{ width }} className="relative flex shrink-0 flex-col border-l border-border bg-background p-3">
			<div
				role="separator"
				aria-orientation="vertical"
				aria-label="Resize side question"
				aria-valuenow={width}
				aria-valuemin={SIDE_PANEL_MIN_WIDTH}
				aria-valuemax={Number.isFinite(max) ? max : undefined}
				tabIndex={0}
				onPointerDown={startDrag}
				onKeyDown={onHandleKey}
				onDoubleClick={reset}
				className={`lh-no-drag absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-accent focus-visible:bg-accent focus-visible:outline-none${dragWidth !== null ? " bg-accent" : ""}`}
			/>
			{children}
		</aside>
	);
}
