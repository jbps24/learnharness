import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { DraftShell, startDraftSession } from "../components/new-session.tsx";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
beforeEach(() => {
	const data = new Map<string, string>();
	Object.defineProperty(globalThis, "sessionStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => data.get(key) ?? null,
			setItem: (key: string, value: string) => { data.set(key, value); },
			removeItem: (key: string) => { data.delete(key); },
		},
	});
});
afterEach(() => {
	if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
	else Reflect.deleteProperty(globalThis, "sessionStorage");
});

describe("NewSession teaching style", () => {
	// plan 024 part 5: DraftShell shows Full depth and Overview first in teach mode
	it("renders Full depth and Overview first choices in teach mode", () => {
		const html = renderToStaticMarkup(
			<DraftShell
				busy={false}
				text=""
				onChange={() => {}}
				onSend={() => {}}
				mode="teach"
			/>,
		);
		assert.ok(html.includes("Full depth"), html);
		assert.ok(html.includes("Overview first"), html);
	});

	// plan 024 part 5: DraftShell hides teaching style choice in practice mode
	it("hides the teaching style choice in practice mode", () => {
		const html = renderToStaticMarkup(
			<DraftShell
				busy={false}
				text=""
				onChange={() => {}}
				onSend={() => {}}
				mode="practice"
			/>,
		);
		assert.ok(!html.includes("Full depth"), html);
		assert.ok(!html.includes("Overview first"), html);
	});

	// plan 024 part 5: DraftShell calls onTeachingStyleChange on selection
	it("calls onTeachingStyleChange when selecting Overview first or Full depth", () => {
		const { window, document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const g = globalThis as unknown as Record<string, unknown>;
		const prev = {
			IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
			window: g.window,
			document: g.document,
			HTMLElement: g.HTMLElement,
			Element: g.Element,
			Node: g.Node,
			ResizeObserver: g.ResizeObserver,
			getComputedStyle: g.getComputedStyle,
		};
		g.IS_REACT_ACT_ENVIRONMENT = true;
		g.window = window;
		g.document = document;
		g.HTMLElement = window.HTMLElement;
		g.Element = window.Element;
		g.Node = window.Node;
		g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
		g.getComputedStyle ??= () => ({ overflow: "auto", overflowY: "auto", overflowX: "auto", getPropertyValue: () => "" });
		const root = createRoot(document.getElementById("root")!);
		const seen: string[] = [];
		try {
			act(() => {
				root.render(
					<InteractionLayersProvider>
						<DraftShell
							busy={false}
							text=""
							onChange={() => {}}
							onSend={() => {}}
							mode="teach"
							teachingStyle="full"
							onTeachingStyleChange={(style) => { seen.push(style); }}
						/>
					</InteractionLayersProvider>,
				);
			});
			const buttons = [...document.querySelectorAll("button")];
			const overviewBtn = buttons.find((b) => (b.textContent ?? "").includes("Overview first"));
			const fullBtn = buttons.find((b) => (b.textContent ?? "").includes("Full depth"));
			assert.ok(overviewBtn && fullBtn, "expected Full depth and Overview first buttons");
			act(() => {
				overviewBtn.click();
			});
			act(() => {
				fullBtn.click();
			});
			assert.deepEqual(seen, ["overview-first", "full"]);
		} finally {
			act(() => {
				root.unmount();
			});
			g.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
			g.window = prev.window;
			g.document = prev.document;
			g.HTMLElement = prev.HTMLElement;
			g.Element = prev.Element;
			g.Node = prev.Node;
			g.ResizeObserver = prev.ResizeObserver;
			g.getComputedStyle = prev.getComputedStyle;
		}
	});

	// plan 024 part 5: startDraftSession sends teachingStyle overview-first in teach mode
	it("sends teachingStyle overview-first with the create in teach mode", async () => {
		let body: Record<string, unknown> | null = null;
		const f = (async (_url: string, init?: RequestInit) => {
			body = JSON.parse(String(init?.body));
			return new Response(JSON.stringify({ id: "c_ov" }), { status: 201 });
		}) as unknown as typeof fetch;
		await startDraftSession("learn calculus", f, undefined, undefined, undefined, undefined, "overview-first");
		assert.deepEqual(body, { title: "learn calculus", teachingStyle: "overview-first" });
	});

	// plan 024 part 5: startDraftSession omits teachingStyle in practice mode
	it("omits teachingStyle in practice mode even if overview-first is passed", async () => {
		let body: Record<string, unknown> | null = null;
		const f = (async (_url: string, init?: RequestInit) => {
			body = JSON.parse(String(init?.body));
			return new Response(JSON.stringify({ id: "c_prac" }), { status: 201 });
		}) as unknown as typeof fetch;
		await startDraftSession("drill calculus", f, "practice", undefined, undefined, undefined, "overview-first");
		assert.deepEqual(body, { title: "drill calculus", kind: "practice" });
	});
});
