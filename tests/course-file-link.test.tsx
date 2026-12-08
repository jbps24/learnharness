import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { CourseFileLinksContext, CourseFileLinksProvider } from "../components/course-file-link.tsx";
import { MarkdownDisplayOnlyContext } from "../components/md-blocks.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import type { CourseMaterial } from "../src/core/contracts/course.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

async function flush() {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function makeMaterial(paths: string[]): CourseMaterial {
	return {
		files: paths.map((p) => ({
			path: p,
			addedAt: "2026-12-07T00:00:00.000Z",
			via: "learner",
			binding: true,
			status: "assigned",
		})),
		methods: [],
		conflicts: [],
	};
}

async function mountHarness(options: {
	openCourseFile?: (chatId: string, path: string) => Promise<void>;
	fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const win = dom.window;
	const doc = dom.document;

	const listeners = new Map<string, Array<(data: string) => void>>();
	let openHandler: (() => void) | null = null;
	const source: NotifySource = {
		close() { listeners.clear(); openHandler = null; },
		onOpen(cb) { openHandler = cb; },
		onEvent(name, cb) {
			const list = listeners.get(name) ?? [];
			list.push(cb);
			listeners.set(name, list);
		},
	};

	const bridge = options.openCourseFile ? { openCourseFile: options.openCourseFile } : undefined;
	Object.defineProperty(win, "lh", { configurable: true, writable: true, value: bridge });

	const globals: Record<string, unknown> = {
		React,
		window: win,
		self: win,
		document: doc,
		HTMLElement: win.HTMLElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		MouseEvent: win.MouseEvent,
		CustomEvent: win.CustomEvent,
		fetch: options.fetchImpl,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const container = doc.getElementById("root")!;
	const root = createRoot(container);
	const connect = () => source;

	const render = async (node: React.ReactNode) => {
		await act(async () => {
			root.render(
				<ServerEventsProvider connect={connect}>
					{node}
				</ServerEventsProvider>,
			);
		});
		await flush();
	};

	cleanup = async () => {
		await act(async () => {
			root.unmount();
		});
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	return {
		doc,
		container,
		render,
		emitEvent(name: string, payload: unknown) {
			const raw = JSON.stringify(payload);
			for (const cb of listeners.get(name) ?? []) cb(raw);
		},
		triggerResync() {
			openHandler?.();
		},
	};
}

describe("CourseFileLink and MessageResponse", () => {
	// plan 050 part 1: listed file renders a button without [blocked]; click calls bridge once with chatId and listed path
	it("renders a listed file link as a button without [blocked] and opens it via the bridge on click", async () => {
		const opened: Array<[string, string]> = [];
		const h = await mountHarness({
			openCourseFile: async (chatId, path) => {
				opened.push([chatId, path]);
			},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/\u00fc.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [notes](file:///course/u%CC%88.pdf#page=2)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		const buttons = [...h.doc.querySelectorAll("button")];
		assert.equal(buttons.length, 1);
		const btn = buttons[0]!;
		assert.equal(btn.textContent, "notes");
		assert.equal(btn.getAttribute("title"), "/course/\u00fc.pdf");
		// plan 050 part 1: the button has the look of a chat link (font-medium text-primary underline)
		assert.equal(btn.getAttribute("type"), "button");
		const classes = (btn.getAttribute("class") ?? "").split(/\s+/);
		for (const c of ["font-medium", "text-primary", "underline"]) assert.ok(classes.includes(c), `missing class ${c}`);

		await act(async () => {
			btn.click();
		});
		await flush();
		assert.deepEqual(opened, [["chat-1", "/course/\u00fc.pdf"]]);
	});

	// plan 050 part 1: unlisted file renders plain name with no button and no [blocked]
	it("renders plain text with no button and no [blocked] for an unlisted file", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [other.pdf](file:///course/other.pdf)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("other.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: no openCourseFile bridge renders plain name with no button and no [blocked]
	it("renders plain text with no button when window.lh.openCourseFile bridge is absent", async () => {
		const h = await mountHarness({
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [a.pdf](file:///course/a.pdf)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("a.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: no provider renders plain name with no button and no [blocked]
	it("renders plain text with no button when outside CourseFileLinksProvider", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<MessageResponse mode="static">{"See [a.pdf](file:///course/a.pdf)."}</MessageResponse>,
		);

		assert.ok(h.container.textContent?.includes("a.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: failed request leaves links as plain text with no button and no [blocked]
	it("renders plain text with no button when the course request fails", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ error: "fail" }, 500),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [a.pdf](file:///course/a.pdf)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("a.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: MarkdownDisplayOnlyContext true renders plain name with no button and no [blocked]
	it("renders plain text with no button inside MarkdownDisplayOnlyContext", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MarkdownDisplayOnlyContext.Provider value={true}>
					<MessageResponse mode="static">{"See [a.pdf](file:///course/a.pdf)."}</MessageResponse>
				</MarkdownDisplayOnlyContext.Provider>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("a.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: answer options wrapped in CourseFileLinksContext value null render plain name with no button
	it("renders plain text with no button inside an answer option (null CourseFileLinksContext)", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<CourseFileLinksContext.Provider value={null}>
					<MessageResponse mode="static">{"Option [a.pdf](file:///course/a.pdf)"}</MessageResponse>
				</CourseFileLinksContext.Provider>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("a.pdf"));
		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: no href starting with file: is ever in the output, also for raw HTML <a href="file:///x">
	it("never emits an href starting with file:, including for raw HTML anchors", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/x"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{'[md](file:///x) and <a href="FILE:///x">raw</a>'}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		const hrefs = [...h.doc.querySelectorAll("[href]")].map((el) => el.getAttribute("href") ?? "");
		for (const href of hrefs) {
			assert.equal(/^file:/i.test(href), false, `Unexpected file: href ${href}`);
		}
	});

	// plan 050 part 1: model text containing <lh-file-link path="/x"> or [x](#lh-file=%2Fx) opens nothing for unlisted path
	it("opens nothing for model text containing raw lh-file-link or #lh-file= for an unlisted path", async () => {
		const opened: Array<[string, string]> = [];
		const h = await mountHarness({
			openCourseFile: async (chatId, path) => {
				opened.push([chatId, path]);
			},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/listed.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{'<lh-file-link path="/x">raw</lh-file-link> and [hash](#lh-file=%2Fx)'}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.equal(h.doc.querySelectorAll("button").length, 0);
		assert.deepEqual(opened, []);
	});

	// plan 050 part 1: an invalid file: URL (foreign host, bad encoding) and an undecodable #lh-file= value become an empty path: plain text, no button, no [blocked]
	it("renders plain text for invalid file: URLs and undecodable #lh-file= values", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"[one](file://server/a.pdf) [two](file:///tmp/%ZZ.pdf) [three](#lh-file=%ZZ)"}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.equal(h.container.textContent?.includes("[blocked]"), false);
		assert.equal(h.doc.querySelectorAll("button").length, 0);
		assert.ok(h.container.textContent?.includes("one"));
		assert.ok(h.container.textContent?.includes("two"));
	});

	// plan 050 part 1: a raw HTML anchor with a file: href is marked after raw parsing, so a listed file opens
	it("renders a listed raw HTML file anchor as a button", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{'See <a href="file:///course/a.pdf">raw</a>.'}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		const buttons = [...h.doc.querySelectorAll("button")];
		assert.equal(buttons.length, 1);
		assert.equal(buttons[0]!.textContent, "raw");
	});

	// plan 050 part 1: a link with no path is never a button, even when the list holds an empty entry
	it("renders plain text for a link with an empty path even if an empty path is listed", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial([""]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [nowhere](file://server/a.pdf)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.ok(h.container.textContent?.includes("nowhere"));
		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: a failed request leaves links plain, even if the error body lists files
	it("ignores the body of an error response", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial(["/course/a.pdf"]), nodes: [] }, 500),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"See [a.pdf](file:///course/a.pdf)."}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		assert.equal(h.doc.querySelectorAll("button").length, 0);
	});

	// plan 050 part 1: switching chats clears the list and loads the new chat's files
	it("reloads the file list when the chat changes", async () => {
		const requests: string[] = [];
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async (input) => {
				const url = String(input);
				requests.push(url);
				const files = url.includes("chat-2") ? ["/course/b.pdf"] : ["/course/a.pdf"];
				return jsonResponse({ material: makeMaterial(files), nodes: [] });
			},
		});
		const text = "[a](file:///course/a.pdf) [b](file:///course/b.pdf)";

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{text}</MessageResponse>
			</CourseFileLinksProvider>,
		);
		assert.deepEqual([...h.doc.querySelectorAll("button")].map((b) => b.textContent), ["a"]);

		await h.render(
			<CourseFileLinksProvider chatId="chat-2">
				<MessageResponse mode="static">{text}</MessageResponse>
			</CourseFileLinksProvider>,
		);
		assert.deepEqual(requests, ["/api/chats/chat-1/course", "/api/chats/chat-2/course"]);
		assert.deepEqual([...h.doc.querySelectorAll("button")].map((b) => b.textContent), ["b"]);
	});

	// plan 050 part 1: https: links render as before; javascript: links still show [blocked]
	it("keeps https: links as normal links and javascript: links as [blocked]", async () => {
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async () => jsonResponse({ material: makeMaterial([]), nodes: [] }),
		});

		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"[ext](https://example.com) and [bad](javascript:alert(1))"}</MessageResponse>
			</CourseFileLinksProvider>,
		);

		const extLink = h.doc.querySelector('[data-streamdown="link"]');
		assert.ok(extLink, "https: link should render as Streamdown link");
		assert.equal(extLink.textContent, "ext");
		assert.ok(h.container.textContent?.includes("[blocked]"), "javascript: link should show [blocked]");
	});

	// plan 050 part 1: two links cause one request; text without a file link causes none; course-material-changed for this chat reloads, for another chat does not
	it("fetches once for multiple links, never without a link, and reloads only on matching chat event or resync", async () => {
		const requests: string[] = [];
		let files = ["/course/a.pdf"];
		const h = await mountHarness({
			openCourseFile: async () => {},
			fetchImpl: async (input) => {
				requests.push(String(input));
				return jsonResponse({ material: makeMaterial(files), nodes: [] });
			},
		});

		// Text without a file link causes no request, even on resync or course-material-changed
		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"Plain lesson text."}</MessageResponse>
			</CourseFileLinksProvider>,
		);
		assert.equal(requests.length, 0);
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		h.triggerResync();
		await flush();
		assert.equal(requests.length, 0);

		// Two file links cause one request
		await h.render(
			<CourseFileLinksProvider chatId="chat-1">
				<MessageResponse mode="static">{"[a](file:///course/a.pdf) and [b](file:///course/b.pdf)"}</MessageResponse>
			</CourseFileLinksProvider>,
		);
		assert.deepEqual(requests, ["/api/chats/chat-1/course"]);
		assert.equal(h.doc.querySelectorAll("button").length, 1);

		// Event for another chat does not reload
		h.emitEvent("course-material-changed", { chatId: "chat-2" });
		await flush();
		assert.equal(requests.length, 1);

		// Event for this chat reloads
		files = ["/course/a.pdf", "/course/b.pdf"];
		h.emitEvent("course-material-changed", { chatId: "chat-1" });
		await flush();
		assert.equal(requests.length, 2);
		assert.equal(h.doc.querySelectorAll("button").length, 2);

		// Server resync reloads once a link has loaded before
		h.triggerResync();
		await flush();
		assert.equal(requests.length, 3);
	});
});
