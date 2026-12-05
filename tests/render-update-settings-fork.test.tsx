import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import {
	LOCAL_BUILD_TEXT,
	UpdateSettings,
	releaseNotesUrl,
	updateStatusText,
	type UpdateState,
} from "../components/settings/update-settings.tsx";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
});
const restoreModalDom = installModalDom(dom);
after(restoreModalDom);

const roots: { root: Root; host: HTMLElement }[] = [];
const q = (host: ParentNode, id: string) => host.querySelector<HTMLElement>(`[data-testid='${id}']`);
const state = (over: Partial<UpdateState> = {}): UpdateState => ({
	status: "idle",
	version: null,
	revision: 0,
	...over,
});

function installBridge(initial: UpdateState) {
	window.lh = {
		expandWindow() {},
		getUpdateState: () => Promise.resolve(initial),
		onUpdateStatus: () => () => {},
		checkForUpdates: async () => {},
		installUpdate: () => {},
		onOpenSettings: () => () => {},
	};
}

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(<InteractionLayersProvider>{element}</InteractionLayersProvider>);
	});
	return host;
}

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => {
			root.unmount();
		});
		host.remove();
	}
	await new Promise((resolve) => setTimeout(resolve, 5));
	delete window.lh;
});

describe("fork update settings", () => {
	// plan 041 part 3: disabled + local-build shows "This is a local build; it doesn't update itself." and no check button
	it("shows local-build copy and hides check button when disabled with reason local-build", async () => {
		const expected = "This is a local build; it doesn't update itself.";
		assert.equal(LOCAL_BUILD_TEXT, expected);
		assert.equal(updateStatusText(state({ status: "disabled", reason: "local-build" })), expected);

		installBridge(state({ status: "disabled", reason: "local-build" }));
		const host = await mount(
			<UpdateSettings
				autoUpdate={true}
				onAutoUpdateChange={() => {}}
				version="0.7.0"
				homepage="https://github.com/amosblomqvist/learnharness"
			/>,
		);
		assert.equal(q(host, "update-status")?.textContent, expected);
		assert.equal(q(host, "update-check"), null);
	});

	// plan 041 part 3: plain disabled shows no status text
	it("shows no status text for plain disabled", async () => {
		assert.equal(updateStatusText(state({ status: "disabled" })), null);
		assert.equal(updateStatusText(state({ status: "disabled", reason: null })), null);

		installBridge(state({ status: "disabled" }));
		const host = await mount(
			<UpdateSettings
				autoUpdate={true}
				onAutoUpdateChange={() => {}}
				version="0.7.0"
				homepage="https://github.com/amosblomqvist/learnharness"
			/>,
		);
		assert.equal(q(host, "update-status"), null);
	});

	// plan 041 part 3: version 0.7.0-fork.3 links to https://github.com/jbps24/learnharness/releases/tag/v0.7.0-fork.3
	it("links fork version 0.7.0-fork.3 release notes to the fork repository", async () => {
		const expected = "https://github.com/jbps24/learnharness/releases/tag/v0.7.0-fork.3";
		assert.equal(
			releaseNotesUrl("0.7.0-fork.3", "https://github.com/amosblomqvist/learnharness"),
			expected,
		);

		installBridge(state({ status: "idle" }));
		const host = await mount(
			<UpdateSettings
				autoUpdate={true}
				onAutoUpdateChange={() => {}}
				version="0.7.0-fork.3"
				homepage="https://github.com/amosblomqvist/learnharness"
			/>,
		);
		assert.equal(q(host, "release-notes")?.getAttribute("href"), expected);
	});

	// plan 041 part 3: otherwise the link needs both version and homepage, else null; fork versions ignore the homepage
	it("releaseNotesUrl returns null without version or homepage for non-fork versions", () => {
		const upstream = "https://github.com/amosblomqvist/learnharness";
		assert.equal(releaseNotesUrl("", upstream), null);
		assert.equal(releaseNotesUrl("0.7.0", ""), null);
		assert.equal(
			releaseNotesUrl("0.7.0-fork.3", ""),
			"https://github.com/jbps24/learnharness/releases/tag/v0.7.0-fork.3",
		);
	});

	// plan 041 part 3: version 0.7.0 with the upstream homepage keeps the upstream link
	it("keeps upstream release notes link for non-fork version 0.7.0", async () => {
		const upstream = "https://github.com/amosblomqvist/learnharness";
		const expected = `${upstream}/releases/tag/v0.7.0`;
		assert.equal(releaseNotesUrl("0.7.0", upstream), expected);

		installBridge(state({ status: "idle" }));
		const host = await mount(
			<UpdateSettings
				autoUpdate={true}
				onAutoUpdateChange={() => {}}
				version="0.7.0"
				homepage={upstream}
			/>,
		);
		assert.equal(q(host, "release-notes")?.getAttribute("href"), expected);
	});
});
