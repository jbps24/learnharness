/**
 * The graph canvas must follow a devicePixelRatio change that leaves the
 * CSS size alone: dragging the window from a Retina screen (DPR 2) to a
 * QHD screen (DPR 1). A CSS content-box ResizeObserver never fires for
 * that, so the backing store kept its 2× size and every frame landed in
 * its top-left quarter over the stale 2× frame (user report 2026-12-02).
 * The renderer observes the device-pixel content box, which Chromium
 * reports on a DPR change; this pins that registration and the resulting
 * backing-store resize.
 */

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";

type Observed = { target: Element; options?: ResizeObserverOptions; callback: ResizeObserverCallback };

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, document: g.document, ResizeObserver: g.ResizeObserver, Path2D: g.Path2D };

afterEach(() => {
	g.window = saved.window;
	g.document = saved.document;
	g.ResizeObserver = saved.ResizeObserver;
	g.Path2D = saved.Path2D;
});

function setup(dpr: number, { deviceBoxSupported = true } = {}) {
	const { window: win } = parseHTML("<!doctype html><html><body><canvas></canvas></body></html>");
	const winRecord = win as unknown as Record<string, unknown>;
	winRecord.devicePixelRatio = dpr;
	g.window = win;
	g.document = win.document;
	g.Path2D = class {};

	const observed: Observed[] = [];
	g.ResizeObserver = class {
		constructor(private readonly callback: ResizeObserverCallback) {}
		observe(target: Element, options?: ResizeObserverOptions) {
			// Safari: the box enum lacks this value → WebIDL TypeError.
			if (!deviceBoxSupported && options?.box === "device-pixel-content-box") {
				throw new TypeError("The provided value 'device-pixel-content-box' is not a valid enum value");
			}
			observed.push({ target, options, callback: this.callback });
		}
		unobserve() {}
		disconnect() {}
	};

	const canvas = win.document.querySelector("canvas") as unknown as HTMLCanvasElement;
	Object.defineProperty(canvas, "clientWidth", { value: 400 });
	Object.defineProperty(canvas, "clientHeight", { value: 300 });
	// No real 2d context in linkedom: every context method is a no-op.
	const ctx = new Proxy({}, { get: () => () => undefined });
	(canvas as unknown as { getContext: () => unknown }).getContext = () => ctx;

	const noop = () => {};
	const renderer = new GraphCanvasRenderer(canvas, {
		onSelect: noop,
		onContext: noop,
		onStageClick: noop,
		onCameraMove: noop,
		onCommit: noop,
	} as never);
	return { win: winRecord, canvas, observed, renderer };
}

test("the canvas is observed on its device-pixel content box", () => {
	const { canvas, observed } = setup(2);
	const devicePixel = observed.find(
		(o) => o.target === canvas && o.options?.box === "device-pixel-content-box",
	);
	assert.ok(devicePixel, `observe calls: ${JSON.stringify(observed.map((o) => o.options ?? null))}`);
});

test("a DPR change alone resizes the backing store to the new ratio", () => {
	const { win, canvas, observed } = setup(2);
	assert.equal(canvas.width, 800);
	assert.equal(canvas.height, 600);

	// Window moves to the DPR 1 screen: CSS size unchanged, only the
	// device-pixel box changes — Chromium fires that observation alone.
	win.devicePixelRatio = 1;
	const devicePixel = observed.find(
		(o) => o.target === canvas && o.options?.box === "device-pixel-content-box",
	);
	assert.ok(devicePixel, "no device-pixel-content-box observation registered");
	devicePixel.callback([], {} as ResizeObserver);

	assert.equal(canvas.width, 400);
	assert.equal(canvas.height, 300);
});

test("an engine without the device-pixel box falls back to the plain observation", () => {
	const { canvas, observed } = setup(2, { deviceBoxSupported: false });
	assert.equal(observed.length, 1);
	assert.equal(observed[0]!.target, canvas);
	assert.equal(observed[0]!.options, undefined);
});
