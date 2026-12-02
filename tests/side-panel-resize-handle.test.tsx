import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";

const STORAGE_KEY = "lh:side-panel-width";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

function createStorage(initial?: Record<string, string>): Storage {
	const map = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		get length() { return map.size; },
		clear() { map.clear(); },
		getItem(key: string) { return map.get(key) ?? null; },
		key(index: number) { return [...map.keys()][index] ?? null; },
		removeItem(key: string) { map.delete(key); },
		setItem(key: string, value: string) { map.set(key, value); },
	};
}

async function flush(rounds = 3) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

function pointerEvent(win: Window, type: string, clientX: number): Event {
	const PointerCtor = (win as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent;
	if (PointerCtor) return new PointerCtor(type, { bubbles: true, clientX });
	const MouseCtor = (win as unknown as { MouseEvent?: typeof MouseEvent }).MouseEvent;
	if (MouseCtor) return Object.assign(new MouseCtor(type, { bubbles: true, clientX }), { pointerId: 1 });
	return Object.assign(new win.Event(type, { bubbles: true }), { clientX, pointerId: 1 });
}

function keyEvent(win: Window, key: string): Event {
	const KeyCtor = (win as unknown as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent;
	if (KeyCtor) return new KeyCtor("keydown", { bubbles: true, key });
	return Object.assign(new win.Event("keydown", { bubbles: true }), { key });
}

async function mountPanel(options: { rowWidth?: number; storage?: Storage } = {}) {
	const dom = parseHTML("<html><body><div id='row'></div></body></html>");
	const win = dom.window;
	const doc = dom.document;
	const storage = options.storage ?? createStorage();
	let currentRowWidth = options.rowWidth ?? 1600;

	const row = doc.getElementById("row")!;
	Object.defineProperty(row, "clientWidth", {
		configurable: true,
		get: () => currentRowWidth,
	});

	Object.defineProperty(win, "localStorage", { configurable: true, writable: true, value: storage });

	const observers = new Set<{ target: Element; cb: ResizeObserverCallback; instance: ResizeObserver }>();
	class StubResizeObserver {
		private entry: { target: Element; cb: ResizeObserverCallback; instance: ResizeObserver } | null = null;
		constructor(private readonly cb: ResizeObserverCallback) {}
		observe(target: Element) {
			this.entry = { target, cb: this.cb, instance: this as unknown as ResizeObserver };
			observers.add(this.entry);
			queueMicrotask(() => {
				if (this.entry && observers.has(this.entry)) {
					this.cb([{ target }] as unknown as ResizeObserverEntry[], this.entry.instance);
				}
			});
		}
		unobserve() {}
		disconnect() {
			if (this.entry) observers.delete(this.entry);
			this.entry = null;
		}
		takeRecords() { return []; }
	}
	class StubObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
		takeRecords() { return []; }
	}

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
		localStorage: storage,
		ResizeObserver: StubResizeObserver,
		MutationObserver: StubObserver,
		IntersectionObserver: StubObserver,
		requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const { SideThreadPanel } = await import("../components/side-thread.tsx");
	const root = createRoot(row);

	await act(async () => {
		root.render(
			<SideThreadPanel>
				<div data-testid="panel-child">child</div>
			</SideThreadPanel>,
		);
	});
	await flush();

	let unmounted = false;
	const unmount = async () => {
		if (unmounted) return;
		unmounted = true;
		await act(async () => {
			root.unmount();
		});
	};

	cleanup = async () => {
		await unmount();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const fireRowResize = async (nextWidth: number) => {
		currentRowWidth = nextWidth;
		await act(async () => {
			for (const entry of observers) {
				entry.cb([{ target: entry.target }] as unknown as ResizeObserverEntry[], entry.instance);
			}
		});
	};

	const aside = row.querySelector("aside") as HTMLElement;
	const handle = aside.querySelector('[role="separator"]') as HTMLElement | null;
	return { win, storage, aside, handle, fireRowResize, unmount, observers };
}

describe("side panel resize handle", () => {
	// plan 039 part 1: no stored value, row 1600 -> 352px and separator ARIA attributes
	it("defaults to 352px and renders vertical separator with ARIA bounds when storage is empty", async () => {
		const { aside, handle } = await mountPanel({ rowWidth: 1600 });
		assert.equal(aside.style.width, "352px");
		assert.ok(handle, "resize handle with role='separator' should render");
		assert.equal(handle.getAttribute("aria-label"), "Resize side question");
		assert.equal(handle.getAttribute("aria-orientation"), "vertical");
		assert.equal(handle.getAttribute("aria-valuenow"), "352");
		assert.equal(handle.getAttribute("aria-valuemin"), "280");
		assert.equal(handle.getAttribute("aria-valuemax"), "960");
		// plan 039 part 1: the handle is the first child of the <aside>
		assert.equal(aside.firstElementChild, handle);
	});

	// plan 039 part 1: pointercancel saves the live width and removes the window listeners
	it("saves on pointercancel and stops listening afterwards", async () => {
		const { win, storage, aside, handle } = await mountPanel({ rowWidth: 1600 });
		assert.ok(handle, "resize handle should render");
		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
		});
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 900));
		});
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointercancel", 900));
		});
		assert.equal(storage.getItem(STORAGE_KEY), "452");
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 800));
			win.dispatchEvent(pointerEvent(win, "pointerup", 800));
		});
		assert.equal(aside.style.width, "452px");
		assert.equal(storage.getItem(STORAGE_KEY), "452");
	});

	// plan 039 part 1: the ResizeObserver is disconnected on unmount
	it("disconnects the ResizeObserver on unmount", async () => {
		const { unmount, observers } = await mountPanel({ rowWidth: 1600 });
		assert.ok(observers.size > 0, "an observer should be active while mounted");
		await unmount();
		assert.equal(observers.size, 0);
	});

	// plan 039 part 1: stored "500" -> 500px
	it("restores stored width on mount", async () => {
		const storage = createStorage({ [STORAGE_KEY]: "500" });
		const { aside, handle } = await mountPanel({ rowWidth: 1600, storage });
		assert.equal(aside.style.width, "500px");
		assert.equal(handle?.getAttribute("aria-valuenow"), "500");
	});

	// plan 039 part 1: drag from 1000 to 900 -> 452px live without storing, pointerup stores "452"
	it("updates width live during drag and stores only on pointerup", async () => {
		const { win, storage, aside, handle } = await mountPanel({ rowWidth: 1600 });
		assert.ok(handle, "resize handle should render");

		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
		});
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 900));
		});

		assert.equal(aside.style.width, "452px");
		assert.equal(storage.getItem(STORAGE_KEY), null);

		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointerup", 900));
		});

		assert.equal(aside.style.width, "452px");
		assert.equal(storage.getItem(STORAGE_KEY), "452");
	});

	// plan 039 part 1: drag past max at row 1200 from 1000 to 0 -> 560px, pointerup stores "560"
	it("clamps drag to row max width and stores clamped width on pointerup", async () => {
		const { win, storage, aside, handle } = await mountPanel({ rowWidth: 1200 });
		assert.ok(handle, "resize handle should render");

		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
		});
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 0));
		});

		assert.equal(aside.style.width, "560px");

		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointerup", 0));
		});

		assert.equal(storage.getItem(STORAGE_KEY), "560");
	});

	// plan 039 part 1: row shrink is display-only, stored "500" -> 360px at row 1000 -> 500px at row 1600
	it("shrinks display width when row shrinks without overwriting stored width and restores on widen", async () => {
		const storage = createStorage({ [STORAGE_KEY]: "500" });
		const { aside, fireRowResize } = await mountPanel({ rowWidth: 1600, storage });
		assert.equal(aside.style.width, "500px");

		await fireRowResize(1000);
		assert.equal(aside.style.width, "360px");
		assert.equal(storage.getItem(STORAGE_KEY), "500");

		await fireRowResize(1600);
		assert.equal(aside.style.width, "500px");
		assert.equal(storage.getItem(STORAGE_KEY), "500");
	});

	// plan 039 part 1: keys ArrowLeft/ArrowRight/Home
	it("resizes by 16px with ArrowLeft/ArrowRight and resets with Home", async () => {
		const { win, storage, aside, handle } = await mountPanel({ rowWidth: 1600 });
		assert.ok(handle, "resize handle should render");
		assert.equal(aside.style.width, "352px");

		await act(async () => {
			handle.dispatchEvent(keyEvent(win, "ArrowLeft"));
		});
		assert.equal(aside.style.width, "368px");
		assert.equal(storage.getItem(STORAGE_KEY), "368");

		await act(async () => {
			handle.dispatchEvent(keyEvent(win, "ArrowRight"));
		});
		assert.equal(aside.style.width, "352px");
		assert.equal(storage.getItem(STORAGE_KEY), "352");

		await act(async () => {
			handle.dispatchEvent(keyEvent(win, "ArrowLeft"));
		});
		assert.equal(aside.style.width, "368px");

		await act(async () => {
			handle.dispatchEvent(keyEvent(win, "Home"));
		});
		assert.equal(aside.style.width, "352px");
		assert.equal(storage.getItem(STORAGE_KEY), null);
	});

	// plan 039 part 1: double-click after a drag -> 352 and key removed
	it("resets width and removes storage key on double-click after a drag", async () => {
		const { win, storage, aside, handle } = await mountPanel({ rowWidth: 1600 });
		assert.ok(handle, "resize handle should render");

		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
		});
		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 900));
			win.dispatchEvent(pointerEvent(win, "pointerup", 900));
		});
		assert.equal(aside.style.width, "452px");
		assert.equal(storage.getItem(STORAGE_KEY), "452");

		await act(async () => {
			handle.dispatchEvent(new win.Event("dblclick", { bubbles: true }));
		});
		assert.equal(aside.style.width, "352px");
		assert.equal(storage.getItem(STORAGE_KEY), null);
	});

	// plan 039 part 1: throwing storage renders 352px and drag/pointerup does not throw
	it("falls back to 352px and does not throw when localStorage methods throw", async () => {
		const throwingStorage: Storage = {
			get length() { return 0; },
			clear() {},
			key() { return null; },
			removeItem() { throw new Error("storage unavailable"); },
			getItem() { throw new Error("storage unavailable"); },
			setItem() { throw new Error("storage unavailable"); },
		};

		const { win, aside, handle } = await mountPanel({ rowWidth: 1600, storage: throwingStorage });
		assert.equal(aside.style.width, "352px");
		assert.ok(handle, "resize handle should render");

		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
			win.dispatchEvent(pointerEvent(win, "pointermove", 900));
			win.dispatchEvent(pointerEvent(win, "pointerup", 900));
		});
		assert.equal(aside.style.width, "452px");
	});

	// plan 039 part 1: unmount mid-drag -> later window pointermove/pointerup neither throws nor writes storage
	it("removes window drag listeners on unmount mid-drag without writing storage", async () => {
		const { win, storage, handle, unmount } = await mountPanel({ rowWidth: 1600 });
		assert.ok(handle, "resize handle should render");

		await act(async () => {
			handle.dispatchEvent(pointerEvent(win, "pointerdown", 1000));
		});

		await unmount();

		await act(async () => {
			win.dispatchEvent(pointerEvent(win, "pointermove", 900));
			win.dispatchEvent(pointerEvent(win, "pointerup", 900));
		});
		assert.equal(storage.getItem(STORAGE_KEY), null);
	});
});
