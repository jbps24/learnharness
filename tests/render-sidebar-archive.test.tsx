import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SessionsSidebar, SidebarProvider } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";

function item(overrides: Partial<ChatListItem>): ChatListItem {
	return {
		id: "c1",
		title: "Test session",
		kind: "teach",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		messageCount: 4,
		phase: "probe",
		pendingQuestion: false,
		pendingProblem: false,
		busy: false,
		compacting: false,
		...overrides,
	};
}

interface RecordedPut {
	url: string;
	method: string;
	body: unknown;
}

const GLOBAL_KEYS = [
	"window",
	"document",
	"HTMLElement",
	"Element",
	"Node",
	"Event",
	"MouseEvent",
	"CustomEvent",
	"localStorage",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"CSS",
	"self",
	"ResizeObserver",
	"IntersectionObserver",
	"MutationObserver",
	"fetch",
] as const;

describe("SessionsSidebar archive section", () => {
	let savedGlobals: Record<string, unknown> = {};
	let storage: Map<string, string>;
	let root: Root | null = null;
	let doc: Document;
	let win: Window & typeof globalThis;
	let archiveRequests: RecordedPut[] = [];
	let currentChats: ChatListItem[] = [];
	let archiveStatus = 200;
	let chatsFetches = 0;

	beforeEach(() => {
		savedGlobals = {};
		for (const key of GLOBAL_KEYS) {
			savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
		}

		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		win = dom.window as unknown as Window & typeof globalThis;
		doc = dom.document as unknown as Document;

		storage = new Map<string, string>();
		storage.set("lh:sidebar-open", "1");
		const localStorageMock = {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => {
				storage.set(k, String(v));
			},
			removeItem: (k: string) => {
				storage.delete(k);
			},
			clear: () => {
				storage.clear();
			},
			key: (i: number) => [...storage.keys()][i] ?? null,
			get length() {
				return storage.size;
			},
		};

		Object.defineProperty(win, "innerWidth", { value: 1440, configurable: true });
		Object.defineProperty(win, "innerHeight", { value: 900, configurable: true });
		Object.defineProperty(win, "localStorage", { value: localStorageMock, configurable: true });
		Object.defineProperty(win, "navigator", { value: { userAgent: "node" }, configurable: true });

		if (!dom.HTMLElement.prototype.getBoundingClientRect) {
			dom.HTMLElement.prototype.getBoundingClientRect = () => ({
				top: 100,
				bottom: 130,
				left: 10,
				right: 200,
				width: 190,
				height: 30,
				x: 10,
				y: 100,
				toJSON: () => ({}),
			});
		}
		if (!dom.Element.prototype.scrollIntoView) {
			dom.Element.prototype.scrollIntoView = () => {};
		}

		// linkedom has no layout: give elements zero size so overlay-scroll measures "no overflow"
		for (const prop of ["scrollHeight", "clientHeight", "scrollTop"]) {
			Object.defineProperty(dom.Element.prototype, prop, { get: () => 0, set: () => {}, configurable: true });
			Object.defineProperty(dom.HTMLElement.prototype, prop, { get: () => 0, set: () => {}, configurable: true });
		}

		const g = globalThis as Record<string, unknown>;
		g.window = win;
		g.document = doc;
		g.HTMLElement = dom.HTMLElement;
		g.Element = dom.Element;
		g.Node = dom.Node;
		g.Event = dom.Event;
		g.MouseEvent = dom.MouseEvent;
		g.CustomEvent = dom.CustomEvent;
		Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true, writable: true });
		g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0);
		g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
		g.CSS = { escape: (s: string) => s };
		g.self = globalThis;
		class NoopObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
		g.ResizeObserver = NoopObserver;
		g.IntersectionObserver = NoopObserver;
		g.MutationObserver = NoopObserver;

		archiveRequests = [];
		currentChats = [];
		archiveStatus = 200;
		chatsFetches = 0;
		g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
			if (url === "/api/chats") {
				chatsFetches++;
				return new Response(JSON.stringify({ chats: currentChats }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "/api/graph/sources") {
				return new Response(JSON.stringify({ organization: { version: 1, folders: [], placements: {} }, notes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/archive") && init?.method === "PUT") {
				archiveRequests.push({
					url,
					method: init.method,
					body: init.body ? JSON.parse(String(init.body)) : null,
				});
				return new Response(JSON.stringify({ archivedAt: "2026-12-04T12:00:00.000Z" }), {
					status: archiveStatus,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
		};
	});

	afterEach(async () => {
		if (root) {
			const r = root;
			root = null;
			await act(async () => {
				r.unmount();
			});
		}
		for (const key of GLOBAL_KEYS) {
			Object.defineProperty(globalThis, key, { value: savedGlobals[key], configurable: true, writable: true });
		}
	});

	async function mountSidebar(chats: ChatListItem[]) {
		currentChats = chats;
		const container = doc.getElementById("root")!;
		root = createRoot(container);
		const router = {
			push: () => {},
			replace: () => {},
			back: () => {},
			forward: () => {},
			refresh: () => {},
			prefetch: () => {},
		};
		await act(async () => {
			root!.render(
				<AppRouterContext.Provider value={router as never}>
					<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
						<InteractionLayersProvider>
							<SidebarProvider>
								<SessionsSidebar />
							</SidebarProvider>
						</InteractionLayersProvider>
					</ServerEventsProvider>
				</AppRouterContext.Provider>,
			);
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}

	// plan 040 part 2: no archived chat -> no section
	it("renders no Archive section when there are no archived chats", async () => {
		await mountSidebar([item({ id: "c1", title: "Active lecture" })]);
		assert.ok(doc.querySelector('[data-testid="sidebar-archive"]') === null, "no Archive section");
		assert.ok(doc.querySelector('[data-testid="session-rows"] [data-session-id="c1"]'));
	});

	// plan 040 part 2: one archived -> header Archive with count 1, collapsed, row not in main list
	it("renders collapsed Archive header with count 1 and excludes archived row from main list", async () => {
		await mountSidebar([
			item({ id: "c1", title: "Active lecture" }),
			item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		assert.ok(doc.querySelector('[data-testid="session-rows"] [data-session-id="a1"]') === null, "a1 not in main list");
		const section = doc.querySelector('[data-testid="sidebar-archive"]');
		assert.ok(section, "Archive section should be rendered");
		const header = section.querySelector("button[aria-expanded]");
		assert.ok(header, "Archive header button should have aria-expanded");
		assert.equal(header.getAttribute("aria-expanded"), "false");
		assert.match(header.textContent ?? "", /Archive/);
		assert.match(header.textContent ?? "", /1/);
		assert.ok(section.querySelector('[data-session-id="a1"]') === null, "collapsed: no rows");
	});

	// plan 040 part 2: stored "1" in lh:archive-open -> rows shown
	it("shows archived rows when lh:archive-open is stored as '1'", async () => {
		storage.set("lh:archive-open", "1");
		await mountSidebar([
			item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		const section = doc.querySelector('[data-testid="sidebar-archive"]');
		assert.ok(section);
		const header = section.querySelector("button[aria-expanded]");
		assert.equal(header?.getAttribute("aria-expanded"), "true");
		assert.ok(section.querySelector('[data-session-id="a1"]'));
	});

	// plan 040 part 2: toggling the Archive header writes lh:archive-open
	it("toggling the Archive header writes lh:archive-open", async () => {
		await mountSidebar([
			item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		const section = doc.querySelector('[data-testid="sidebar-archive"]')!;
		const header = section.querySelector("button[aria-expanded]") as HTMLButtonElement;
		assert.equal(header.getAttribute("aria-expanded"), "false");

		await act(async () => {
			header.click();
		});
		assert.equal(header.getAttribute("aria-expanded"), "true");
		assert.equal(storage.get("lh:archive-open"), "1");
		assert.ok(section.querySelector('[data-session-id="a1"]'));

		await act(async () => {
			header.click();
		});
		assert.equal(header.getAttribute("aria-expanded"), "false");
		assert.equal(storage.get("lh:archive-open"), "0");
	});

	// plan 040 part 2: chevron points right when collapsed, down when open
	it("shows a right chevron when collapsed and a down chevron when open", async () => {
		await mountSidebar([
			item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		const header = doc.querySelector('[data-testid="sidebar-archive"] button[aria-expanded]') as HTMLButtonElement;
		assert.ok(header.querySelector("svg.lucide-chevron-right"), "collapsed: right chevron");
		assert.equal(header.querySelector("svg.lucide-chevron-down"), null);
		await act(async () => {
			header.click();
		});
		assert.ok(header.querySelector("svg.lucide-chevron-down"), "open: down chevron");
		assert.equal(header.querySelector("svg.lucide-chevron-right"), null);
	});

	// plan 040 part 2: a query matching an archived title shows it with the section open, stored key unchanged
	it("opens the Archive section for a matching query without changing lh:archive-open", async () => {
		storage.set("lh:archive-open", "0");
		await mountSidebar([
			item({ id: "c1", title: "Linear algebra" }),
			item({ id: "a1", title: "Quantum optics", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		const search = doc.querySelector('[data-testid="session-search"]') as HTMLInputElement;
		await act(async () => {
			search.value = "optics";
			const propsKey = Object.keys(search).find((k) => k.startsWith("__reactProps$"));
			assert.ok(propsKey);
			(search as unknown as Record<string, { onChange?: (e: { target: HTMLInputElement; currentTarget: HTMLInputElement }) => void }>)[propsKey]!.onChange?.({ target: search, currentTarget: search });
		});
		const section = doc.querySelector('[data-testid="sidebar-archive"]')!;
		const header = section.querySelector("button[aria-expanded]");
		assert.equal(header?.getAttribute("aria-expanded"), "true");
		assert.ok(section.querySelector('[data-session-id="a1"]'));
		assert.equal(storage.get("lh:archive-open"), "0");
	});

	// plan 040 part 2: context menu shows Archive for normal chat and sends PUT /api/chats/<id>/archive
	it("shows Archive in context menu for normal chat and sends PUT with archived: true", async () => {
		await mountSidebar([item({ id: "c1", title: "Active lecture" })]);
		const row = doc.querySelector('[data-testid="session-row"][data-session-id="c1"]')!;
		await act(async () => {
			row.dispatchEvent(new win.Event("contextmenu", { bubbles: true, cancelable: true }));
		});
		const menu = doc.body.querySelector('[data-testid="session-context-menu"]');
		assert.ok(menu, "session context menu should open");
		const archiveBtn = [...menu.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Archive");
		assert.ok(archiveBtn, "Archive menu item should be present");

		await act(async () => {
			archiveBtn.click();
		});
		assert.deepEqual(archiveRequests, [{ url: "/api/chats/c1/archive", method: "PUT", body: { archived: true } }]);
	});

	// plan 040 part 2: context menu shows Unarchive for archived chat and sends PUT /api/chats/<id>/archive
	it("shows Unarchive in context menu for archived chat and sends PUT with archived: false", async () => {
		storage.set("lh:archive-open", "1");
		await mountSidebar([
			item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" }),
		]);
		const row = doc.querySelector('[data-testid="session-row"][data-session-id="a1"]')!;
		await act(async () => {
			row.dispatchEvent(new win.Event("contextmenu", { bubbles: true, cancelable: true }));
		});
		const menu = doc.body.querySelector('[data-testid="session-context-menu"]');
		assert.ok(menu, "session context menu should open");
		const unarchiveBtn = [...menu.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Unarchive");
		assert.ok(unarchiveBtn, "Unarchive menu item should be present");

		await act(async () => {
			unarchiveBtn.click();
		});
		assert.deepEqual(archiveRequests, [{ url: "/api/chats/a1/archive", method: "PUT", body: { archived: false } }]);
	});

	async function openMenu(id: string) {
		const row = doc.querySelector(`[data-testid="session-row"][data-session-id="${id}"]`)!;
		await act(async () => {
			row.dispatchEvent(new win.Event("contextmenu", { bubbles: true, cancelable: true }));
		});
		return doc.body.querySelector('[data-testid="session-context-menu"]')!;
	}

	// plan 040 part 2: menu item sits after Rename
	it("places the Archive item right after Rename", async () => {
		await mountSidebar([item({ id: "c1", title: "Active lecture" })]);
		const menu = await openMenu("c1");
		const labels = [...menu.querySelectorAll("button")].map((b) => b.textContent?.trim());
		const rename = labels.indexOf("Rename");
		assert.ok(rename >= 0);
		assert.equal(labels[rename + 1], "Archive");
	});

	// plan 040 part 2: click closes the menu and patches local chats optimistically
	it("archiving closes the menu and moves the row to the Archive section", async () => {
		await mountSidebar([item({ id: "c1", title: "Active lecture" })]);
		const menu = await openMenu("c1");
		const btn = [...menu.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Archive")!;
		await act(async () => {
			btn.click();
		});
		assert.ok(doc.body.querySelector('[data-testid="session-context-menu"]') === null, "menu closed");
		assert.ok(doc.querySelector('[data-testid="session-rows"] [data-session-id="c1"]') === null, "c1 left main list");
		const section = doc.querySelector('[data-testid="sidebar-archive"]');
		assert.ok(section, "Archive section appears");
		assert.match(section.querySelector("button[aria-expanded]")?.textContent ?? "", /1/);
	});

	// plan 040 part 2: unarchiving moves the row back to the main list
	it("unarchiving closes the menu and moves the row back to the main list", async () => {
		storage.set("lh:archive-open", "1");
		await mountSidebar([item({ id: "a1", title: "Archived lecture", archivedAt: "2026-12-01T10:00:00.000Z" })]);
		const menu = await openMenu("a1");
		const btn = [...menu.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Unarchive")!;
		await act(async () => {
			btn.click();
		});
		assert.ok(doc.body.querySelector('[data-testid="session-context-menu"]') === null, "menu closed");
		assert.ok(doc.querySelector('[data-testid="session-rows"] [data-session-id="a1"]'));
		assert.ok(doc.querySelector('[data-testid="sidebar-archive"]') === null, "no Archive section");
	});

	// plan 040 part 2: refreshes on failure
	it("a failed PUT refreshes the chat list and restores the row", async () => {
		await mountSidebar([item({ id: "c1", title: "Active lecture" })]);
		archiveStatus = 500;
		const before = chatsFetches;
		const menu = await openMenu("c1");
		const btn = [...menu.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Archive")!;
		await act(async () => {
			btn.click();
		});
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		assert.ok(chatsFetches > before, "list is re-fetched after the failure");
		assert.ok(doc.querySelector('[data-testid="session-rows"] [data-session-id="c1"]'));
		assert.ok(doc.querySelector('[data-testid="sidebar-archive"]') === null, "no Archive section");
	});

	// plan 040 part 2: the archive list follows the kind filter
	it("the kind filter applies to the Archive section", async () => {
		storage.set("lh:archive-open", "1");
		storage.set("lh:session-kind-filter", "practice");
		await mountSidebar([
			item({ id: "a1", title: "Archived teach", kind: "teach", archivedAt: "2026-12-01T10:00:00.000Z" }),
			item({ id: "a2", title: "Archived practice", kind: "practice", archivedAt: "2026-12-02T10:00:00.000Z" }),
		]);
		const section = doc.querySelector('[data-testid="sidebar-archive"]')!;
		assert.ok(section.querySelector('[data-session-id="a2"]'));
		assert.ok(section.querySelector('[data-session-id="a1"]') === null, "teach chat filtered out");
	});
});
