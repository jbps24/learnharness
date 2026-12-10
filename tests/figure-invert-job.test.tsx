import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DispatchCard } from "../components/artifacts/dispatch-card.tsx";
import { SubagentSteerCard } from "../components/artifacts/steer-card.tsx";
import { VisualOutputCard } from "../components/artifacts/visual-output-card.tsx";
import { ChatActionsContext } from "../components/chat.tsx";
import {
	FiguresAtDispatchContext,
	buildFiguresAtDispatch,
	type FigureAtDispatch,
} from "../components/figures-at-dispatch-context.ts";
import { JobsContext } from "../components/jobs-context.ts";
import type { JobRecord } from "../src/core/contracts/jobs.ts";
import type { LhViewMessage } from "../src/core/view.ts";

(globalThis as { React?: typeof React }).React = React;

const SVG_DATA = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><circle cx="50" cy="30" r="20"/></svg>';

function createDomHarness() {
	const dom = parseHTML("<html><body><div id='mount'></div></body></html>");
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
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	const root = createRoot(dom.document.querySelector("#mount")!);
	return {
		dom,
		root,
		cleanup: async () => {
			await act(async () => root.unmount());
			for (const [k, desc] of saved) {
				if (desc) Object.defineProperty(globalThis, k, desc);
				else Reflect.deleteProperty(globalThis, k);
			}
		},
	};
}

function makeVisualJob(overrides: Partial<JobRecord> = {}): JobRecord {
	const ts = "2026-12-10T10:00:00.000Z";
	return {
		id: "job-fig-1",
		kind: "visual",
		chatId: "chat-fig-1",
		toolCallId: "tc-fig-1",
		status: "done",
		activity: "done",
		createdAt: ts,
		updatedAt: ts,
		result: { svg: SVG_DATA },
		...overrides,
	};
}

function makeDispatchMsg(id: string, toolCallId: string): LhViewMessage {
	return {
		id,
		role: "assistant",
		parts: [
			{
				type: "tool-visual",
				toolCallId,
				state: "output-available",
				sourceMessageId: id,
				input: { brief: "circle" },
				output: "dispatched",
			},
		],
	};
}

function makeSteerMsg(jobId: string, toolCallId: string, inverted?: boolean): LhViewMessage {
	return {
		id: `steer_${jobId}`,
		role: "user",
		parts: [
			{
				type: "data-subagent-artifact",
				data: {
					kind: "visual",
					result: { svg: SVG_DATA },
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

const chatActions = {
	chatId: "chat-fig-1",
	syncFromServer: async () => {},
	sendText: () => {},
	openSetup: () => {},
};

describe("buildFiguresAtDispatch (plan 056)", () => {
	// plan 056 part 1: inverted comes from job.ui.inverted when set, even if the steer says otherwise, and entry carries jobId
	it("prefers job.ui.inverted over steer ui.inverted and stores jobId without messageId", () => {
		const messages = [
			makeDispatchMsg("m-1", "tc-1"),
			makeSteerMsg("job-1", "tc-1", false),
			makeDispatchMsg("m-2", "tc-2"),
			makeSteerMsg("job-2", "tc-2", true),
		];
		const jobs = [
			makeVisualJob({ id: "job-1", toolCallId: "tc-1", ui: { inverted: true } }),
			makeVisualJob({ id: "job-2", toolCallId: "tc-2", ui: { inverted: false } }),
		];

		const map = buildFiguresAtDispatch(messages, jobs, () => true);

		assert.deepEqual(map.get("tc-1"), { jobId: "job-1", inverted: true });
		assert.deepEqual(map.get("tc-2"), { jobId: "job-2", inverted: false });
		assert.equal("messageId" in map.get("tc-1")!, false);
		assert.equal("messageId" in map.get("tc-2")!, false);
	});

	// plan 056 part 1: falls back to steer ui.inverted when job.ui is absent, then to false
	it("falls back to steer ui.inverted when job.ui is absent, then to false", () => {
		const messages = [
			makeDispatchMsg("m-1", "tc-1"),
			makeSteerMsg("job-1", "tc-1", true),
			makeDispatchMsg("m-2", "tc-2"),
			makeSteerMsg("job-2", "tc-2"),
			makeDispatchMsg("m-3", "tc-3"),
		];
		const jobs = [
			makeVisualJob({ id: "job-1", toolCallId: "tc-1" }),
			makeVisualJob({ id: "job-2", toolCallId: "tc-2" }),
			makeVisualJob({ id: "job-3", toolCallId: "tc-3" }),
		];

		const map = buildFiguresAtDispatch(messages, jobs, () => true);

		assert.deepEqual(map.get("tc-1"), { jobId: "job-1", inverted: true });
		assert.deepEqual(map.get("tc-2"), { jobId: "job-2", inverted: false });
		assert.deepEqual(map.get("tc-3"), { jobId: "job-3", inverted: false });
	});
});

describe("VisualOutputCard persistence target (plan 056)", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 056 part 1: VisualOutputCard with jobId POSTs { input: { jobId, inverted: true } }
	it("POSTs jobId payload when jobId is provided", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<VisualOutputCard output={{ svg: SVG_DATA }} jobId="job-fig-1" messageId="steer_job-fig-1" />
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.equal(init.method, "POST");
		assert.deepEqual(JSON.parse(init.body as string), { input: { jobId: "job-fig-1", inverted: true } });
	});

	// plan 056 part 1: VisualOutputCard with only messageId POSTs the messageId body
	it("POSTs messageId payload when only messageId is provided", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<VisualOutputCard output={{ svg: SVG_DATA }} messageId="steer_legacy" />
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.deepEqual(JSON.parse(init.body as string), { input: { messageId: "steer_legacy", inverted: true } });
	});

	// plan 056 part 1: VisualOutputCard with neither jobId nor messageId makes no fetch
	it("toggles locally with no fetch when neither jobId nor messageId is provided", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<VisualOutputCard output={{ svg: SVG_DATA }} />
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});

		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.equal(fetchMock.mock.callCount(), 0);
	});
});

describe("DispatchCard invert state and persistence (plan 056)", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 056 part 1: done visual job with ui: { inverted: true } renders inverted on visual-svg
	it("renders done visual job with ui.inverted=true with the invert filter style", async () => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const job = makeVisualJob({ ui: { inverted: true } });

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<FiguresAtDispatchContext.Provider value={new Map()}>
						<DispatchCard toolCallId={job.toolCallId} kind="visual" />
					</FiguresAtDispatchContext.Provider>
				</JobsContext.Provider>,
			);
		});

		const svgHolder = dom.document.querySelector('[data-testid="visual-svg"]') as HTMLElement | null;
		assert.ok(svgHolder);
		assert.equal(svgHolder.style.filter, "invert(1) hue-rotate(180deg)");
	});

	// plan 056 part 1: DispatchCard takes initialInverted from the context entry (here the steer's value, job.ui absent)
	it("renders inverted from the context entry when job.ui is absent", async () => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const job = makeVisualJob();
		const map = new Map<string, FigureAtDispatch>([[job.toolCallId, { jobId: job.id, inverted: true }]]);

		await act(async () => {
			root.render(
				<JobsContext.Provider value={[job]}>
					<FiguresAtDispatchContext.Provider value={map}>
						<DispatchCard toolCallId={job.toolCallId} kind="visual" />
					</FiguresAtDispatchContext.Provider>
				</JobsContext.Provider>,
			);
		});

		const svgHolder = dom.document.querySelector('[data-testid="visual-svg"]') as HTMLElement | null;
		assert.ok(svgHolder);
		assert.equal(svgHolder.style.filter, "invert(1) hue-rotate(180deg)");
	});

	// plan 056 part 1: toggle at DispatchCard before any steer exists POSTs the jobId body
	it("POSTs jobId payload when toggled before any steer exists", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
		const job = makeVisualJob();
		const map = new Map<string, FigureAtDispatch>([[job.toolCallId, { jobId: job.id, inverted: false }]]);

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={map}>
							<DispatchCard toolCallId={job.toolCallId} kind="visual" />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.deepEqual(JSON.parse(init.body as string), { input: { jobId: job.id, inverted: true } });
	});
});

describe("SubagentSteerCard fallback invert state and persistence (plan 056)", () => {
	let cleanupDom: (() => Promise<void>) | null = null;

	afterEach(async () => {
		if (cleanupDom) {
			await cleanupDom();
			cleanupDom = null;
		}
	});

	// plan 056 part 1: steer card fallback with its job in JobsContext uses job.ui.inverted and POSTs jobId
	it("uses job.ui.inverted and POSTs jobId when job is in JobsContext", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
		const job = makeVisualJob({ id: "job-fallback", toolCallId: "tc-fallback", ui: { inverted: true } });
		const steer = makeSteerMsg("job-fallback", "tc-fallback", false);

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={new Map()}>
							<SubagentSteerCard message={steer} />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const svgHolder = dom.document.querySelector('[data-testid="visual-svg"]') as HTMLElement | null;
		assert.equal(svgHolder?.style.filter, "invert(1) hue-rotate(180deg)");

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.deepEqual(JSON.parse(init.body as string), { input: { jobId: "job-fallback", inverted: false } });
	});

	// plan 056 part 1: read order at the steer card — job in JobsContext with no job.ui falls back to the steer's ui.inverted, and still saves by jobId
	it("falls back to steer ui.inverted and POSTs jobId when the job in JobsContext has no ui", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
		const job = makeVisualJob({ id: "job-steer-value", toolCallId: "tc-steer-value" });
		const steer = makeSteerMsg("job-steer-value", "tc-steer-value", true);

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={new Map()}>
							<SubagentSteerCard message={steer} />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		assert.equal(toggle.getAttribute("aria-checked"), "true");

		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.deepEqual(JSON.parse(init.body as string), { input: { jobId: "job-steer-value", inverted: false } });
	});

	// plan 056 part 1: steer card fallback without a job in JobsContext uses steer value and POSTs messageId
	it("uses steer ui.inverted and POSTs messageId when no job is in JobsContext", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		cleanupDom = cleanup;
		const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
		const steer = makeSteerMsg("job-legacy", "tc-legacy", true);

		await act(async () => {
			root.render(
				<ChatActionsContext.Provider value={chatActions}>
					<JobsContext.Provider value={[]}>
						<FiguresAtDispatchContext.Provider value={new Map()}>
							<SubagentSteerCard message={steer} />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>
				</ChatActionsContext.Provider>,
			);
		});

		const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		assert.equal(toggle.getAttribute("aria-checked"), "true");

		await act(async () => {
			toggle.click();
		});

		assert.equal(fetchMock.mock.callCount(), 1);
		const [url, init] = fetchMock.mock.calls[0]!.arguments as [string, RequestInit];
		assert.equal(url, "/api/chats/chat-fig-1/artifact-ui");
		assert.deepEqual(JSON.parse(init.body as string), { input: { messageId: "steer_job-legacy", inverted: false } });
	});
});

describe("SubagentSteerCard fallback when the jobs feed loads after mount (plan 056)", () => {
	// plan 056 part 1: read order holds once the job record arrives
	it("re-seeds the switch from job.ui.inverted", async () => {
		const { dom, root, cleanup } = createDomHarness();
		const job = makeVisualJob({ id: "job-late", toolCallId: "tc-late", ui: { inverted: true } });
		const steer = makeSteerMsg("job-late", "tc-late", false);
		const render = (jobs: JobRecord[]) =>
			act(async () => {
				root.render(
					<JobsContext.Provider value={jobs}>
						<SubagentSteerCard message={steer} />
					</JobsContext.Provider>,
				);
			});
		const checked = () =>
			dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]')?.getAttribute("aria-checked");
		try {
			await render([]);
			assert.equal(checked(), "false");
			await render([job]);
			assert.equal(checked(), "true");
		} finally {
			await cleanup();
		}
	});
});

describe("DispatchCard default invert state and non-invertible learner image (plan 056)", () => {
	// plan 056 part 1: figure with no inverted flag anywhere renders un-inverted (not defaulting to true)
	it("renders done visual job un-inverted when both context entry and job.ui are absent", async () => {
		const { dom, root, cleanup } = createDomHarness();
		try {
			const job = makeVisualJob();

			await act(async () => {
				root.render(
					<JobsContext.Provider value={[job]}>
						<FiguresAtDispatchContext.Provider value={new Map()}>
							<DispatchCard toolCallId={job.toolCallId} kind="visual" />
						</FiguresAtDispatchContext.Provider>
					</JobsContext.Provider>,
				);
			});

			const svgHolder = dom.document.querySelector('[data-testid="visual-svg"]') as HTMLElement | null;
			assert.ok(svgHolder);
			assert.ok(!svgHolder.style.filter);
			const toggle = dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]');
			assert.equal(toggle?.getAttribute("aria-checked"), "false");
		} finally {
			await cleanup();
		}
	});

	// plan 056 part 1: annotated learner image (result.image present) never renders inverted even when initialInverted is true
	it("never inverts an annotated learner image even with initialInverted=true", async (t) => {
		const { dom, root, cleanup } = createDomHarness();
		try {
			t.mock.method(globalThis, "fetch", async () =>
				Response.json({ mimeType: "image/png", data: "AA==", width: 100, height: 60 }),
			);

			await act(async () => {
				root.render(
					<ChatActionsContext.Provider value={chatActions}>
						<VisualOutputCard
							output={{ svg: SVG_DATA, image: { path: "/tmp/photo.png", snapshotId: "snap-1" } }}
							jobId="job-photo-1"
							initialInverted={true}
						/>
					</ChatActionsContext.Provider>,
				);
			});
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});

			const svgHolder = dom.document.querySelector('[data-testid="visual-svg"]') as HTMLElement | null;
			assert.ok(svgHolder);
			assert.ok(!svgHolder.style.filter);
			assert.equal(dom.document.querySelector('[data-testid="toggle-invert-figure-brightness"]'), null);
		} finally {
			await cleanup();
		}
	});
});
