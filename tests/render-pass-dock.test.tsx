import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PassDock } from "../components/pass-dock.tsx";

describe("PassDock", () => {
	// plan 024 part 5: renders pass-dock with Start detail pass and Keep going in overview buttons
	it("renders pass-dock with Start detail pass and Keep going in overview buttons", () => {
		const html = renderToStaticMarkup(
			<PassDock
				busy={false}
				onStartDetail={() => {}}
				onStay={() => {}}
			/>,
		);
		assert.match(html, /data-testid="pass-dock"/);
		assert.ok(html.includes("Start detail pass"), html);
		assert.ok(html.includes("Keep going in overview"), html);
	});

	// plan 024 part 5: clicks call onStartDetail and onStay once each
	it("calls onStartDetail and onStay once each when clicked", () => {
		const { window, document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const g = globalThis as unknown as Record<string, unknown>;
		const prev = {
			IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
			window: g.window,
			document: g.document,
			HTMLElement: g.HTMLElement,
			Element: g.Element,
			Node: g.Node,
		};
		g.IS_REACT_ACT_ENVIRONMENT = true;
		g.window = window;
		g.document = document;
		g.HTMLElement = window.HTMLElement;
		g.Element = window.Element;
		g.Node = window.Node;
		const root = createRoot(document.getElementById("root")!);
		let starts = 0;
		let stays = 0;
		try {
			act(() => {
				root.render(
					<PassDock
						busy={false}
						onStartDetail={() => { starts++; }}
						onStay={() => { stays++; }}
					/>,
				);
			});
			const buttons = [...document.querySelectorAll("button")];
			const start = buttons.find((b) => (b.textContent ?? "").includes("Start detail pass"));
			const stay = buttons.find((b) => (b.textContent ?? "").includes("Keep going in overview"));
			assert.ok(start && stay);
			act(() => {
				start.click();
			});
			assert.equal(starts, 1);
			assert.equal(stays, 0);
			act(() => {
				stay.click();
			});
			assert.equal(starts, 1);
			assert.equal(stays, 1);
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
		}
	});

	// plan 024 part 5: busy -> both buttons disabled
	it("disables both buttons while busy", () => {
		const html = renderToStaticMarkup(
			<PassDock
				busy={true}
				onStartDetail={() => {}}
				onStay={() => {}}
			/>,
		);
		const buttons = [...parseHTML(html).document.querySelectorAll("button")];
		assert.equal(buttons.length, 2);
		for (const button of buttons) {
			assert.equal(button.hasAttribute("disabled"), true);
		}
	});

	// plan 024 part 5: error="x" -> pass-dock-error with x, none without error
	it("renders pass-dock-error only when error is set", () => {
		const withError = renderToStaticMarkup(
			<PassDock
				busy={false}
				error="x"
				onStartDetail={() => {}}
				onStay={() => {}}
			/>,
		);
		const doc = parseHTML(withError).document;
		const err = doc.querySelector('[data-testid="pass-dock-error"]');
		assert.ok(err, 'expected data-testid="pass-dock-error"');
		assert.ok((err.textContent ?? "").includes("x"));

		const withoutError = renderToStaticMarkup(
			<PassDock
				busy={false}
				onStartDetail={() => {}}
				onStay={() => {}}
			/>,
		);
		assert.ok(!withoutError.includes('data-testid="pass-dock-error"'));
	});
});
