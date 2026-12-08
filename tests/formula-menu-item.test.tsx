import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { FormulaMenuItem } from "../components/formula-menu-item.tsx";
import type { ChatSummary } from "../src/core/index.ts";

type ChatInput = Pick<ChatSummary, "id" | "kind" | "formulaSheet">;

const savedGlobals = {
	window: globalThis.window,
	document: globalThis.document,
	HTMLElement: globalThis.HTMLElement,
	Node: globalThis.Node,
	fetch: globalThis.fetch,
	alert: globalThis.alert,
	actEnv: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
};

let activeRoot: Root | null = null;

function setupDom(options?: {
	chooseFormulaFile?: (mode: "new" | "existing") => Promise<string | null>;
	fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	(globalThis as unknown as { window: unknown }).window = dom.window;
	(globalThis as unknown as { document: unknown }).document = dom.document;
	(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.HTMLElement;
	(globalThis as unknown as { Node: unknown }).Node = dom.Node;

	const alerts: string[] = [];
	const alertFn = (msg?: unknown) => { alerts.push(String(msg ?? "")); };
	(dom.window as unknown as { alert: typeof alertFn }).alert = alertFn;
	globalThis.alert = alertFn;

	if (options?.chooseFormulaFile) {
		(dom.window as unknown as { lh?: unknown }).lh = { chooseFormulaFile: options.chooseFormulaFile };
	}

	const fetchCalls: Array<{ url: string; method: string; body: unknown }> = [];
	const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const method = init?.method ?? "GET";
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
		fetchCalls.push({ url, method, body });
		if (options?.fetchImpl) return options.fetchImpl(input, init);
		return new Response(JSON.stringify({ formulaSheet: { enabled: true, fileName: "Formulas.md" } }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	globalThis.fetch = fetchFn as typeof fetch;
	(dom.window as unknown as { fetch: typeof fetch }).fetch = fetchFn as typeof fetch;

	const container = dom.document.getElementById("root")!;
	const root = createRoot(container);
	activeRoot = root;

	return {
		dom,
		container,
		alerts,
		fetchCalls,
		render(chat: ChatInput, callbacks?: { onClose?: () => void; onRefresh?: () => void }) {
			act(() => {
				root.render(
					<FormulaMenuItem
						chat={chat}
						onClose={callbacks?.onClose ?? (() => {})}
						onRefresh={callbacks?.onRefresh ?? (() => {})}
					/>,
				);
			});
		},
	};
}

async function click(dom: ReturnType<typeof parseHTML>, el: Element) {
	await act(async () => {
		el.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

afterEach(() => {
	if (activeRoot) {
		act(() => { activeRoot!.unmount(); });
		activeRoot = null;
	}
	(globalThis as unknown as { window: unknown }).window = savedGlobals.window;
	(globalThis as unknown as { document: unknown }).document = savedGlobals.document;
	(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = savedGlobals.HTMLElement;
	(globalThis as unknown as { Node: unknown }).Node = savedGlobals.Node;
	globalThis.fetch = savedGlobals.fetch;
	globalThis.alert = savedGlobals.alert;
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = savedGlobals.actEnv;
});

describe("FormulaMenuItem", () => {
	// plan 049 part 4: shown only when window.lh?.chooseFormulaFile exists
	it("is hidden when window.lh.chooseFormulaFile is absent", () => {
		const f = setupDom();
		f.render({ id: "c1", kind: "teach" });
		assert.equal(f.container.querySelector('[data-testid="ctx-formulas"]'), null);
	});

	// plan 049 part 4: shown only when the chat is not practice
	it("is hidden for practice chats", () => {
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render({ id: "c1", kind: "practice" });
		assert.equal(f.container.querySelector('[data-testid="ctx-formulas"]'), null);
	});

	// plan 049 part 4: never used -> Collect exam notes, click shows New file…, Existing file… (no Continue)
	it("never used state renders unchecked and clicking reveals New file and Existing file", async () => {
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render({ id: "c1", kind: "teach" });
		const row = f.container.querySelector('[data-testid="ctx-formulas"]')!;
		assert.ok(row);
		assert.equal(row.getAttribute("role"), "menuitemcheckbox");
		assert.equal(row.getAttribute("aria-checked"), "false");
		assert.match(row.textContent ?? "", /Collect exam notes/);

		await click(f.dom, row);
		assert.equal(f.container.querySelector('[data-testid="ctx-formulas-continue"]'), null);
		assert.match(f.container.querySelector('[data-testid="ctx-formulas-new"]')?.textContent ?? "", /New file…/);
		assert.match(f.container.querySelector('[data-testid="ctx-formulas-existing"]')?.textContent ?? "", /Existing file…/);
		assert.equal(f.container.querySelector('[data-testid="ctx-formulas-off"]'), null);
	});

	// plan 049 part 4: off with stored file -> Collect exam notes, click shows Continue with <fileName>, New file…, Existing file…
	it("off state with stored file reveals Continue with fileName alongside New and Existing", async () => {
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render({ id: "c1", kind: "teach", formulaSheet: { enabled: false, fileName: "Formulas.md" } });
		const row = f.container.querySelector('[data-testid="ctx-formulas"]')!;
		assert.equal(row.getAttribute("aria-checked"), "false");
		assert.match(row.textContent ?? "", /Collect exam notes/);

		await click(f.dom, row);
		assert.match(f.container.querySelector('[data-testid="ctx-formulas-continue"]')?.textContent ?? "", /Continue with Formulas\.md/);
		assert.ok(f.container.querySelector('[data-testid="ctx-formulas-new"]'));
		assert.ok(f.container.querySelector('[data-testid="ctx-formulas-existing"]'));
	});

	// plan 049 part 4: on -> CheckIcon + Collect exam notes + <fileName>, click turns it off
	it("on state renders checked with CheckIcon and fileName and click turns it off", async () => {
		const events: string[] = [];
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render(
			{ id: "c1", kind: "teach", formulaSheet: { enabled: true, fileName: "Formulas.md" } },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		const row = f.container.querySelector('[data-testid="ctx-formulas"]')!;
		assert.equal(row.getAttribute("role"), "menuitemcheckbox");
		assert.equal(row.getAttribute("aria-checked"), "true");
		assert.ok(row.querySelector("svg"), "renders CheckIcon");
		assert.match(row.textContent ?? "", /Collect exam notes/);
		assert.match(row.textContent ?? "", /Formulas\.md/);

		await click(f.dom, row);
		assert.deepEqual(f.fetchCalls, [{ url: "/api/chats/c1/formula-sheet", method: "PUT", body: { enabled: false } }]);
		assert.deepEqual(events, ["close", "refresh"]);
	});

	// plan 049 part 4: on, failed -> second line Last update failed, click turns it off
	it("on failed state shows Last update failed and click turns it off", async () => {
		const events: string[] = [];
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render(
			{ id: "c1", kind: "teach", formulaSheet: { enabled: true, fileName: "Formulas.md", error: "failed" } },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		const row = f.container.querySelector('[data-testid="ctx-formulas"]')!;
		assert.equal(row.getAttribute("aria-checked"), "true");
		assert.ok(row.querySelector("svg"), "renders CheckIcon");
		assert.match(row.textContent ?? "", /Collect exam notes/);
		assert.match(row.textContent ?? "", /Last update failed/);

		await click(f.dom, row);
		assert.deepEqual(f.fetchCalls, [{ url: "/api/chats/c1/formula-sheet", method: "PUT", body: { enabled: false } }]);
		assert.deepEqual(events, ["close", "refresh"]);
	});

	// plan 049 part 4: on, missing -> second line File not found, click shows New file…, Existing file…, Turn off
	it("on missing state shows File not found and click reveals New file, Existing file, Turn off", async () => {
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render({ id: "c1", kind: "teach", formulaSheet: { enabled: true, fileName: "Formulas.md", error: "missing" } });
		const row = f.container.querySelector('[data-testid="ctx-formulas"]')!;
		assert.equal(row.getAttribute("aria-checked"), "true");
		assert.ok(row.querySelector("svg"), "renders CheckIcon");
		assert.match(row.textContent ?? "", /Collect exam notes/);
		assert.match(row.textContent ?? "", /File not found/);

		await click(f.dom, row);
		assert.deepEqual(f.fetchCalls, []);
		assert.ok(f.container.querySelector('[data-testid="ctx-formulas-new"]'));
		assert.ok(f.container.querySelector('[data-testid="ctx-formulas-existing"]'));
		assert.match(f.container.querySelector('[data-testid="ctx-formulas-off"]')?.textContent ?? "", /Turn off/);
	});

	// plan 049 part 4: Continue sends PUT { enabled: true }, closes menu, refreshes list
	it("Continue with fileName sends { enabled: true } and refreshes", async () => {
		const events: string[] = [];
		const f = setupDom({ chooseFormulaFile: async () => { events.push("dialog"); return null; } });
		f.render(
			{ id: "c1", kind: "teach", formulaSheet: { enabled: false, fileName: "Formulas.md" } },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-continue"]')!);
		assert.deepEqual(f.fetchCalls, [{ url: "/api/chats/c1/formula-sheet", method: "PUT", body: { enabled: true } }]);
		assert.deepEqual(events, ["close", "refresh"]);
	});

	// plan 049 part 4: New file closes menu then opens dialog, sends { enabled: true, path, create: true }, refreshes list
	it("New file closes menu before opening dialog and sends { enabled: true, path, create: true }", async () => {
		const events: string[] = [];
		const f = setupDom({
			chooseFormulaFile: async (mode) => {
				events.push(`dialog:${mode}`);
				return "/course/Formulas.md";
			},
		});
		f.render(
			{ id: "c1", kind: "teach" },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-new"]')!);
		assert.deepEqual(f.fetchCalls, [{
			url: "/api/chats/c1/formula-sheet",
			method: "PUT",
			body: { enabled: true, path: "/course/Formulas.md", create: true },
		}]);
		assert.deepEqual(events, ["close", "dialog:new", "refresh"]);
	});

	// plan 049 part 4: Existing file closes menu then opens dialog, sends { enabled: true, path }, refreshes list
	it("Existing file closes menu before opening dialog and sends { enabled: true, path }", async () => {
		const events: string[] = [];
		const f = setupDom({
			chooseFormulaFile: async (mode) => {
				events.push(`dialog:${mode}`);
				return "/course/Existing.md";
			},
		});
		f.render(
			{ id: "c1", kind: "teach" },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-existing"]')!);
		assert.deepEqual(f.fetchCalls, [{
			url: "/api/chats/c1/formula-sheet",
			method: "PUT",
			body: { enabled: true, path: "/course/Existing.md" },
		}]);
		assert.deepEqual(events, ["close", "dialog:existing", "refresh"]);
	});

	// plan 049 part 4: Turn off sends { enabled: false }, closes menu, refreshes list
	it("Turn off from missing state sends { enabled: false } and refreshes", async () => {
		const events: string[] = [];
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render(
			{ id: "c1", kind: "teach", formulaSheet: { enabled: true, fileName: "Formulas.md", error: "missing" } },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-off"]')!);
		assert.deepEqual(f.fetchCalls, [{ url: "/api/chats/c1/formula-sheet", method: "PUT", body: { enabled: false } }]);
		assert.deepEqual(events, ["close", "refresh"]);
	});

	// plan 049 part 4: cancelling sends nothing
	it("cancelling the file dialog sends no request and does not refresh", async () => {
		const events: string[] = [];
		const f = setupDom({ chooseFormulaFile: async () => null });
		f.render(
			{ id: "c1", kind: "teach" },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-new"]')!);
		assert.deepEqual(f.fetchCalls, []);
		assert.deepEqual(events, ["close"]);
	});

	// plan 049 part 4: a refused PUT shows the server's error text with window.alert
	it("refused PUT shows server error text with window.alert and does not refresh", async () => {
		const events: string[] = [];
		const f = setupDom({
			chooseFormulaFile: async () => "/data/Formulas.md",
			fetchImpl: async () => new Response(JSON.stringify({ error: "Choose a .md file outside the app's data folder." }), {
				status: 400,
				headers: { "content-type": "application/json" },
			}),
		});
		f.render(
			{ id: "c1", kind: "teach" },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-existing"]')!);
		assert.deepEqual(f.alerts, ["Choose a .md file outside the app's data folder."]);
		assert.deepEqual(events, ["close"]);
	});

	// plan 049 part 4: rejecting bridge shows window.alert and sends no request
	it("rejecting file dialog shows window.alert, sends no request, and does not refresh", async () => {
		const events: string[] = [];
		const f = setupDom({
			chooseFormulaFile: async () => { throw new Error("IPC failed"); },
		});
		f.render(
			{ id: "c1", kind: "teach" },
			{ onClose: () => events.push("close"), onRefresh: () => events.push("refresh") },
		);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas"]')!);
		await click(f.dom, f.container.querySelector('[data-testid="ctx-formulas-new"]')!);
		assert.deepEqual(f.fetchCalls, []);
		assert.deepEqual(f.alerts, ["The file dialog could not be opened."]);
		assert.deepEqual(events, ["close"]);
	});
});
