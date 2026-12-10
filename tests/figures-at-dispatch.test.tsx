import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { SubagentSteerCard } from "../components/artifacts/steer-card.tsx";
import { ChatActionsContext } from "../components/chat.tsx";
import { FiguresAtDispatchContext, buildFiguresAtDispatch, type FigureAtDispatch } from "../components/figures-at-dispatch-context.ts";
import { JobsContext } from "../components/jobs-context.ts";
import type { JobKind, JobRecord } from "../src/core/contracts/jobs.ts";
import type { LhViewMessage } from "../src/core/view.ts";
import { modelsNotConfigured } from "../src/core/settings.ts";

(globalThis as { React?: typeof React }).React = React;

const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>';

function setupDom() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		MutationObserver: dom.window.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const root = createRoot(dom.document.querySelector("#root")!);
	return {
		dom,
		root,
		cleanup: async () => {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

// A boolean, never the node itself: a failing assert would try to print the whole linkedom graph.
function has(dom: ReturnType<typeof setupDom>["dom"], testId: string): boolean {
	return dom.document.querySelector(`[data-testid="${testId}"]`) !== null;
}

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
	const iso = "2026-12-01T12:00:00.000Z";
	return {
		id: "job-1",
		kind: "visual",
		chatId: "chat-1",
		toolCallId: "call-1",
		status: "done",
		activity: "drawing figure",
		createdAt: iso,
		updatedAt: iso,
		result: { svg: SAMPLE_SVG },
		...overrides,
	};
}

function makeVisualAssistantMessage(id: string, toolCallId: string): LhViewMessage {
	return {
		id,
		role: "assistant",
		parts: [
			{
				type: "tool-visual",
				toolCallId,
				state: "output-available",
				sourceMessageId: id,
				input: { brief: "triangle" },
				output: "dispatched",
			},
		],
	};
}

function makeVisualSteerMessage(jobId: string, toolCallId: string, svg: string, inverted?: boolean): LhViewMessage {
	return {
		id: `steer_${jobId}`,
		role: "user",
		parts: [
			{
				type: "data-subagent-artifact",
				data: {
					kind: "visual",
					result: { svg },
					...(inverted !== undefined ? { ui: { inverted } } : {}),
				},
			},
		],
		metadata: {
			subagentResult: {
				jobId,
				kind: "visual",
				toolCallId,
			},
		},
	};
}

describe("buildFiguresAtDispatch", () => {
	// plan 055 part 1: map builder includes drawn visual parts whose job is done with a non-empty svg
	it("includes drawn tool-visual parts with a done job and non-empty svg", () => {
		const messages = [makeVisualAssistantMessage("msg-1", "call-1")];
		const jobs = [makeJob({ id: "job-1", toolCallId: "call-1", status: "done", result: { svg: SAMPLE_SVG } })];

		const result = buildFiguresAtDispatch(messages, jobs, () => true);

		// The steer has not landed: no messageId (the property is optional, so absent or undefined).
		assert.ok(result.has("call-1"));
		assert.equal(result.get("call-1")!.messageId, undefined);
		assert.equal(result.get("call-1")!.inverted, false);
		assert.equal(result.size, 1);
	});

	// plan 055 part 1: picks up steer_<job.id> and ui.inverted when the steer is present
	it("picks up steer messageId and ui.inverted when the steer message is present", () => {
		const messages = [
			makeVisualAssistantMessage("msg-1", "call-1"),
			makeVisualSteerMessage("job-1", "call-1", SAMPLE_SVG, true),
			makeVisualAssistantMessage("msg-2", "call-2"),
			makeVisualSteerMessage("job-2", "call-2", SAMPLE_SVG),
		];
		const jobs = [
			makeJob({ id: "job-1", toolCallId: "call-1" }),
			makeJob({ id: "job-2", toolCallId: "call-2" }),
		];

		const result = buildFiguresAtDispatch(messages, jobs, () => true);

		assert.deepEqual(result.get("call-1"), { messageId: "steer_job-1", inverted: true });
		assert.deepEqual(result.get("call-2"), { messageId: "steer_job-2", inverted: false });
	});

	// plan 055 part 1: map builder includes only drawn visual parts
	it("excludes tool-visual parts that are not drawn", () => {
		const messages = [
			makeVisualAssistantMessage("msg-hidden", "call-hidden"),
			makeVisualAssistantMessage("msg-shown", "call-shown"),
		];
		const jobs = [
			makeJob({ id: "job-hidden", toolCallId: "call-hidden" }),
			makeJob({ id: "job-shown", toolCallId: "call-shown" }),
		];

		const result = buildFiguresAtDispatch(messages, jobs, (part) => part.sourceMessageId === "msg-shown");

		assert.equal(result.has("call-hidden"), false);
		assert.equal(result.has("call-shown"), true);
	});

	// plan 055 part 1: map builder includes only visual parts
	it("excludes non-visual tool parts even when their job is done", () => {
		const messages: LhViewMessage[] = [
			{
				id: "msg-1",
				role: "assistant",
				parts: [
					{ type: "tool-demo", toolCallId: "call-demo", state: "output-available", sourceMessageId: "msg-1" },
					{ type: "tool-research", toolCallId: "call-research", state: "output-available", sourceMessageId: "msg-1" },
					{ type: "tool-pdf", toolCallId: "call-pdf", state: "output-available", sourceMessageId: "msg-1" },
				],
			},
		];
		const jobs = [
			makeJob({ id: "j-demo", kind: "demo", toolCallId: "call-demo", result: { svg: SAMPLE_SVG } }),
			makeJob({ id: "j-res", kind: "research", toolCallId: "call-research", result: { svg: SAMPLE_SVG } }),
			makeJob({ id: "j-pdf", kind: "pdf", toolCallId: "call-pdf", result: { svg: SAMPLE_SVG } }),
		];

		const result = buildFiguresAtDispatch(messages, jobs, () => true);

		assert.equal(result.size, 0);
	});

	// plan 055 part 1: map builder requires a done job with a non-empty svg string
	it("excludes tool-visual parts when job is missing, running, error, or done without usable svg", () => {
		const messages = [
			makeVisualAssistantMessage("m-1", "call-missing"),
			makeVisualAssistantMessage("m-2", "call-running"),
			makeVisualAssistantMessage("m-3", "call-error"),
			makeVisualAssistantMessage("m-4", "call-empty-svg"),
			makeVisualAssistantMessage("m-5", "call-no-svg"),
		];
		const jobs = [
			makeJob({ id: "j-run", toolCallId: "call-running", status: "running" }),
			makeJob({ id: "j-err", toolCallId: "call-error", status: "error", error: "boom" }),
			makeJob({ id: "j-empty", toolCallId: "call-empty-svg", status: "done", result: { svg: "" } }),
			makeJob({ id: "j-none", toolCallId: "call-no-svg", status: "done", result: {} }),
		];

		const result = buildFiguresAtDispatch(messages, jobs, () => true);

		assert.equal(result.size, 0);
	});
});

describe("DispatchCard visual rendering", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 055 part 1: done visual job with svg renders data-testid="visual-card" at dispatch card and no dispatch-settled line
	it("renders VisualOutputCard instead of dispatch-settled when visual job is done with non-empty svg", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const job = makeJob({ status: "done", result: { svg: SAMPLE_SVG } });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.ok(dom.document.querySelector('[data-testid="visual-card"]'));
		assert.equal(has(dom, "dispatch-settled"), false);
	});

	// plan 055 part 1: done visual job with empty svg keeps today's finished line
	it("renders dispatch-settled finished when visual job is done with empty svg", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const job = makeJob({ status: "done", result: { svg: "" } });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		const settled = dom.document.querySelector('[data-testid="dispatch-settled"]');
		assert.ok(settled);
		assert.match(settled.textContent!, /finished/);
	});

	// plan 055 part 1: error visual job keeps today's failed line
	it("renders dispatch-settled failed when visual job has status error", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const job = makeJob({ status: "error", error: "failed to draw" });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		const settled = dom.document.querySelector('[data-testid="dispatch-settled"]');
		assert.ok(settled);
		assert.match(settled.textContent!, /failed/);
	});

	// plan 055 part 1: done visual job without a usable svg (missing or not a string) keeps today's finished line
	it("renders dispatch-settled finished when visual job is done without a svg string", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		for (const result of [{}, { svg: 42 }]) {
			await act(async () => {
				root.render(
					<JobsContext.Provider value={[makeJob({ status: "done", result })]}>
						<DispatchCard toolCallId="call-1" kind="visual" />
					</JobsContext.Provider>,
				);
			});

			assert.equal(has(dom, "visual-card"), false);
			const settled = dom.document.querySelector('[data-testid="dispatch-settled"]');
			assert.ok(settled);
			assert.match(settled.textContent!, /finished/);
		}
	});

	// plan 055 part 1: refused visual job keeps today's refused card
	it("renders dispatch-refused when visual job was refused for missing models", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const job = makeJob({ status: "error", error: modelsNotConfigured([]).error, result: undefined });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		assert.ok(dom.document.querySelector('[data-testid="dispatch-refused"]'));
	});

	// plan 055 part 1: running visual job keeps today's activity card
	it("renders dispatch-card activity when visual job is running", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const job = makeJob({ status: "running", activity: "rendering diagram" });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		assert.ok(dom.document.querySelector('[data-testid="dispatch-card"]'));
		assert.match(dom.document.querySelector('[data-testid="dispatch-activity-line"]')!.textContent!, /rendering diagram/);
	});

	// plan 055 part 1: unknown visual job keeps today's dispatched pulse
	it("renders dispatch-pending when visual job is unknown", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[]}>
					<DispatchCard toolCallId="call-1" kind="visual" />
				</JobsContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		assert.ok(dom.document.querySelector('[data-testid="dispatch-pending"]'));
	});

	// plan 055 part 1: non-visual kinds (research, pdf, demo) done still render the finished line
	it("renders dispatch-settled finished for non-visual done jobs (research, pdf, demo)", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;

		for (const kind of ["research", "pdf", "demo"] as const satisfies readonly JobKind[]) {
			const job = makeJob({ kind, toolCallId: `call-${kind}`, status: "done", result: { svg: SAMPLE_SVG } });
			await act(async () => {
				root.render(
					<JobsContext.Provider value={[job]}>
						<DispatchCard toolCallId={`call-${kind}`} kind={kind} />
					</JobsContext.Provider>,
				);
			});

			assert.equal(has(dom, "visual-card"), false);
			const settled = dom.document.querySelector('[data-testid="dispatch-settled"]');
			assert.ok(settled, `expected dispatch-settled for ${kind}`);
			assert.match(settled.textContent!, /finished/);
		}
	});
});

describe("SubagentSteerCard visual deduplication", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 055 part 1: visual steer with toolCallId in FiguresAtDispatchContext renders nothing
	it("renders nothing for a succeeded visual steer when toolCallId is in FiguresAtDispatchContext", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const map = new Map<string, FigureAtDispatch>([["call-1", { messageId: "steer_job-1", inverted: false }]]);
		const steer = makeVisualSteerMessage("job-1", "call-1", SAMPLE_SVG);

		await act(async () => {
			root.render(
				<FiguresAtDispatchContext.Provider value={map}>
					<SubagentSteerCard message={steer} />
				</FiguresAtDispatchContext.Provider>,
			);
		});

		assert.equal(has(dom, "visual-card"), false);
		assert.equal(dom.document.querySelector("#root")!.innerHTML, "");
	});

	// plan 055 part 1: visual steer not in FiguresAtDispatchContext renders the figure as today
	it("renders the figure when toolCallId is not in FiguresAtDispatchContext", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const steer = makeVisualSteerMessage("job-1", "call-1", SAMPLE_SVG);

		await act(async () => {
			root.render(
				<FiguresAtDispatchContext.Provider value={new Map()}>
					<SubagentSteerCard message={steer} />
				</FiguresAtDispatchContext.Provider>,
			);
		});

		assert.ok(dom.document.querySelector('[data-testid="visual-card"]'));
	});

	// plan 055 part 1: failure steer in the set still renders the failure card
	it("renders the failure card for a failed visual steer even when toolCallId is in FiguresAtDispatchContext", async () => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const map = new Map<string, FigureAtDispatch>([["call-1", { messageId: "steer_job-1", inverted: false }]]);
		const steer = makeVisualSteerMessage("job-1", "call-1", "");

		await act(async () => {
			root.render(
				<FiguresAtDispatchContext.Provider value={map}>
					<SubagentSteerCard message={steer} />
				</FiguresAtDispatchContext.Provider>,
			);
		});

		assert.ok(dom.document.querySelector('[data-testid="visual-card-failed"]'));
	});
});

describe("DispatchCard figure brightness inversion", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 055 part 1: with a steer messageId in the map, toggling POSTs to artifact-ui with messageId steer_<jobId>
	it("seeds initialInverted from FiguresAtDispatchContext and POSTs to artifact-ui with steer messageId on toggle", async (t) => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));

		const job = makeJob({ id: "job-1", toolCallId: "call-1", status: "done", result: { svg: SAMPLE_SVG } });
		const map = new Map<string, FigureAtDispatch>([["call-1", { messageId: "steer_job-1", inverted: true }]]);
		const actions = {
			chatId: "chat-1",
			syncFromServer: async () => {},
			sendText: () => {},
			openSetup: () => {},
		};

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={actions}>
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={map}>
							<DispatchCard toolCallId="call-1" kind="visual" />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement | null;
		assert.ok(toggle);
		assert.equal(toggle.getAttribute("aria-checked"), "true");

		await act(async () => {
			toggle.click();
		});

		assert.equal(toggle.getAttribute("aria-checked"), "false");
		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-1/artifact-ui");
		assert.equal(init.method, "POST");
		assert.deepEqual(JSON.parse(init.body as string), { input: { messageId: "steer_job-1", inverted: false } });
	});

	// plan 055 part 1: without a steer messageId in the map, toggling stays local and makes no fetch
	it("toggles locally without fetching when no steer messageId is in FiguresAtDispatchContext", async (t) => {
		const { dom, root, cleanup } = setupDom();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));

		const job = makeJob({ id: "job-1", toolCallId: "call-1", status: "done", result: { svg: SAMPLE_SVG } });
		const map = new Map<string, FigureAtDispatch>([["call-1", { inverted: false }]]);
		const actions = {
			chatId: "chat-1",
			syncFromServer: async () => {},
			sendText: () => {},
			openSetup: () => {},
		};

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={actions}>
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={map}>
							<DispatchCard toolCallId="call-1" kind="visual" />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement | null;
		assert.ok(toggle);
		assert.equal(toggle.getAttribute("aria-checked"), "false");

		await act(async () => {
			toggle.click();
		});

		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.equal(fetchMock.mock.callCount(), 0);
	});
});
