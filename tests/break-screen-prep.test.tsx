import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BreakScreen } from "../components/break-screen.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	HTMLElement: dom.HTMLElement,
	Element: dom.Element,
	Node: dom.Node,
	KeyboardEvent: dom.KeyboardEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const roots: Array<{ root: Root; host: HTMLElement }> = [];

function renderBreakScreen(prep?: "preparing" | "ready" | "failed") {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	act(() => {
		root.render(
			<InteractionLayersProvider>
				<BreakScreen
					takenAt={Date.now()}
					lengthMinutes={5}
					prep={prep}
					onContinue={() => {}}
				/>
			</InteractionLayersProvider>,
		);
	});
	return document.body.querySelector('[data-testid="break-screen"]')!;
}

afterEach(() => {
	while (roots.length > 0) {
		const entry = roots.pop()!;
		act(() => entry.root.unmount());
		entry.host.remove();
	}
	document.body.innerHTML = "";
});

describe("BreakScreen prep status", () => {
	// plan 028 part 2: "preparing" renders BrailleSpinner + text 1 and data-state="preparing"
	it("renders BrailleSpinner, preparing text, and data-state='preparing'", () => {
		const screen = renderBreakScreen("preparing");
		const prep = screen.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected data-testid='break-prep' element");
		assert.equal(prep.getAttribute("data-state"), "preparing");
		assert.ok(prep.textContent?.includes("Preparing the next part of the lesson…"));
		assert.ok(prep.querySelector('[data-testid="braille-spinner"]'), "expected BrailleSpinner");
	});

	// plan 028 part 2: "ready" renders a check icon + text 2 and data-state="ready"
	it("renders check icon, ready text, and data-state='ready'", () => {
		const screen = renderBreakScreen("ready");
		const prep = screen.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected data-testid='break-prep' element");
		assert.equal(prep.getAttribute("data-state"), "ready");
		assert.ok(prep.textContent?.includes("Ready. You can close the lid."));
		assert.ok(prep.querySelector("svg"), "expected a check icon");
		assert.equal(prep.querySelector('[data-testid="braille-spinner"]'), null);
	});

	// plan 028 part 2: "failed" renders text 3 with no icon and data-state="failed"
	it("renders failed text with no icon and data-state='failed'", () => {
		const screen = renderBreakScreen("failed");
		const prep = screen.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected data-testid='break-prep' element");
		assert.equal(prep.getAttribute("data-state"), "failed");
		assert.ok(prep.textContent?.includes("The next part could not be prepared. It starts when you continue."));
		assert.equal(prep.querySelector("svg"), null);
	});

	// plan 028 part 2: prep undefined renders no status line
	it("renders no status line when prep is undefined", () => {
		const screen = renderBreakScreen(undefined);
		assert.equal(screen.querySelector('[data-testid="break-prep"]'), null);
	});

	// plan 028 part 2: styled as text-sm text-muted-foreground, between break text and Continue lesson
	it("styles the status line and places it between the break text and Continue lesson", () => {
		const screen = renderBreakScreen("ready");
		const prep = screen.querySelector('[data-testid="break-prep"]');
		assert.ok(prep, "expected data-testid='break-prep' element");
		assert.ok(prep.className.includes("text-sm"));
		assert.ok(prep.className.includes("text-muted-foreground"));

		const all = Array.from(screen.querySelectorAll("*"));
		const breakText = all.find(
			(el) => el.tagName === "P" && (el.textContent?.includes("Stand up, move") || el.textContent?.includes("Time's up.")),
		);
		const button = all.find((el) => el.tagName === "BUTTON" && el.textContent?.includes("Continue lesson"));
		assert.ok(breakText, "expected break text element");
		assert.ok(button, "expected Continue lesson button");
		assert.ok(all.indexOf(breakText) < all.indexOf(prep), "status line should follow the break text");
		assert.ok(all.indexOf(prep) < all.indexOf(button), "status line should precede Continue lesson");
	});
});
