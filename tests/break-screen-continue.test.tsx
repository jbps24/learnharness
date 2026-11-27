import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { postBreakInput } from "../components/chat.tsx";

describe("BreakScreen continue via break route", () => {
	// plan 027 part 1: BreakScreen onContinue posts { type: "continue", toolCallId } to /api/chats/[id]/break
	it("posts { input: { type: 'continue', toolCallId } } to the break route and reconciles", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const posting: boolean[] = [];
		const errors: Array<string | undefined> = [];
		let reconciled = 0;

		await postBreakInput({
			chatId: "chat_123",
			input: { type: "continue", toolCallId: "call_break_1" },
			setPosting: (v) => posting.push(v),
			setError: (e) => errors.push(e),
			reconcile: () => { reconciled++; },
			fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
				calls.push({ url: String(url), init });
				return Response.json({ ok: true });
			}) as typeof fetch,
		});

		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, "/api/chats/chat_123/break");
		assert.equal(calls[0]!.init?.method, "POST");
		assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), {
			input: { type: "continue", toolCallId: "call_break_1" },
		});
		assert.equal(reconciled, 1);
		assert.deepEqual(posting, [true, false]);
		assert.deepEqual(errors, [undefined]);
	});

	// plan 027 part 1: errors from Continue show as the break error does today
	it("sets breakError on server error response or network failure", async () => {
		const errors: Array<string | undefined> = [];
		await postBreakInput({
			chatId: "chat_err",
			input: { type: "continue", toolCallId: "call_err" },
			setPosting: () => {},
			setError: (e) => errors.push(e),
			reconcile: () => {},
			fetchFn: (async () => Response.json({ error: "No break is running." }, { status: 400 })) as typeof fetch,
		});
		assert.deepEqual(errors, [undefined, "No break is running."]);

		const netErrors: Array<string | undefined> = [];
		await postBreakInput({
			chatId: "chat_net",
			input: { type: "continue", toolCallId: "call_net" },
			setPosting: () => {},
			setError: (e) => netErrors.push(e),
			reconcile: () => {},
			fetchFn: (async () => { throw new Error("network down"); }) as typeof fetch,
		});
		assert.deepEqual(netErrors, [undefined, "Couldn't reach the app. Try again."]);
	});

	it("falls back to generic error message when server error string is empty", async () => {
		const errors: Array<string | undefined> = [];
		await postBreakInput({
			chatId: "chat_empty_err",
			input: { type: "continue", toolCallId: "call_empty_err" },
			setPosting: () => {},
			setError: (e) => errors.push(e),
			reconcile: () => {},
			fetchFn: (async () => Response.json({ error: "" }, { status: 500 })) as typeof fetch,
		});
		assert.deepEqual(errors, [undefined, "Couldn't reach the app. Try again."]);
	});

	it("renders error and disables Continue lesson when busy on BreakScreen", async () => {
		const { parseHTML } = await import("linkedom");
		const { act, createElement } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { BreakScreen } = await import("../components/break-screen.tsx");
		const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");

		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const g = globalThis as Record<string, unknown>;
		const keys = ["window", "document", "HTMLElement", "Element", "Node", "Event", "IS_REACT_ACT_ENVIRONMENT"] as const;
		const prev = new Map<string, unknown>(keys.map((k) => [k, g[k]]));
		g.window = dom.window;
		g.document = dom.document;
		g.HTMLElement = dom.HTMLElement;
		g.Element = dom.Element;
		g.Node = dom.Node;
		g.Event = dom.Event;
		g.IS_REACT_ACT_ENVIRONMENT = true;

		const container = dom.document.getElementById("root")!;
		const root = createRoot(container);
		try {
			await act(async () => {
				root.render(
					createElement(
						InteractionLayersProvider,
						null,
						createElement(BreakScreen, {
							takenAt: Date.now() - 1000,
							lengthMinutes: 10,
							busy: true,
							error: "No break is running.",
							onContinue: () => {},
						}),
					),
				);
			});
			const errEl = dom.document.body.querySelector('[data-testid="break-screen-error"]');
			assert.equal(errEl?.textContent, "No break is running.");
			const btn = dom.document.body.querySelector("button") as HTMLButtonElement | null;
			assert.equal(Boolean(btn?.disabled || btn?.hasAttribute("disabled")), true);
		} finally {
			await act(async () => {
				root.unmount();
			});
			for (const k of keys) {
				const val = prev.get(k);
				if (val === undefined) delete g[k];
				else g[k] = val;
			}
		}
	});
});
