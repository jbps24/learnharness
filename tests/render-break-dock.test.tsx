import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { BreakDock } from "../components/break-dock.tsx";

describe("BreakDock", () => {
	// plan 023 part 1: renders learning-time line, Take a 10 min break, Keep going, and ring label 10:00
	it("renders break-dock with learningMinutes, Take/Keep going buttons, and 10:00 ring label", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				learningMinutes={46}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		assert.match(html, /data-testid="break-dock"/);
		assert.ok(html.includes("You&#x27;ve been learning for 46 min.") || html.includes("You've been learning for 46 min."), html);
		assert.ok(html.includes("Take a 10 min break"), html);
		assert.ok(html.includes("Keep going"), html);
		assert.ok(html.includes("10:00"), html);
	});

	// plan 023 part 1: learningMinutes undefined -> no "You've been learning" text
	it("omits the learning-time line when learningMinutes is undefined", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		assert.match(html, /data-testid="break-dock"/);
		assert.ok(!html.includes("You&#x27;ve been learning") && !html.includes("You've been learning"), html);
	});

	// plan 023 part 1: oneMoreQuestion -> Answer it first and no Keep going
	it("renders Answer it first instead of Keep going when oneMoreQuestion is true", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				oneMoreQuestion={true}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		assert.ok(html.includes("Answer it first"), html);
		assert.ok(!html.includes("Keep going"), html);
	});

	// plan 023 part 1: lengthMinutes 15 -> Take a 15 min break and 15:00
	it("renders Take a 15 min break and 15:00 when lengthMinutes is 15", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={15}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		assert.ok(html.includes("Take a 15 min break"), html);
		assert.ok(html.includes("15:00"), html);
	});

	// plan 023 part 1: clicks call onTake / onSkip once each
	it("calls onTake and onSkip once each when clicked", () => {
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
		let takes = 0;
		let skips = 0;
		try {
			act(() => {
				root.render(
					<BreakDock
						lengthMinutes={10}
						busy={false}
						onTake={() => { takes++; }}
						onSkip={() => { skips++; }}
					/>,
				);
			});
			const buttons = [...document.querySelectorAll("button")];
			const take = buttons.find((b) => (b.textContent ?? "").includes("Take a 10 min break"));
			const skip = buttons.find((b) => (b.textContent ?? "").includes("Keep going"));
			assert.ok(take && skip);
			act(() => {
				take.click();
			});
			assert.equal(takes, 1);
			assert.equal(skips, 0);
			act(() => {
				skip.click();
			});
			assert.equal(takes, 1);
			assert.equal(skips, 1);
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

	// plan 023 part 1: busy -> both buttons disabled
	it("disables both buttons while busy", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				busy={true}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		const buttons = [...parseHTML(html).document.querySelectorAll("button")];
		assert.equal(buttons.length, 2);
		for (const button of buttons) {
			assert.equal(button.hasAttribute("disabled"), true);
		}
	});

	// plan 023 part 1: error="x" -> break-dock-error with x, none without error
	it("renders break-dock-error only when error is set", () => {
		const withError = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				busy={false}
				error="x"
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		const doc = parseHTML(withError).document;
		const err = doc.querySelector('[data-testid="break-dock-error"]');
		assert.ok(err, 'expected data-testid="break-dock-error"');
		assert.ok((err.textContent ?? "").includes("x"));

		const withoutError = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		assert.ok(!withoutError.includes('data-testid="break-dock-error"'));
	});

	it("renders the exact heading without a trailing question mark", () => {
		const html = renderToStaticMarkup(
			<BreakDock
				lengthMinutes={10}
				busy={false}
				onTake={() => {}}
				onSkip={() => {}}
			/>,
		);
		const heading = parseHTML(html).document.querySelector("p")?.textContent ?? "";
		assert.equal(heading, "Time for a short break");
		assert.ok(!heading.endsWith("?"));
		assert.ok(!html.includes("Time for a short break?"));
	});
});
