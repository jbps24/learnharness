import { LESSON_MIN_WIDTH } from "./sidebar-width";

export const SIDE_PANEL_DEFAULT_WIDTH = 352;
export const SIDE_PANEL_MIN_WIDTH = 280;

export function sidePanelMaxWidth(rowWidth: number): number {
	if (!(rowWidth > 0)) return Infinity;
	return Math.max(SIDE_PANEL_MIN_WIDTH, rowWidth - LESSON_MIN_WIDTH);
}

export function sidePanelWidth(wanted: number, rowWidth: number): number {
	return Math.min(Math.max(Math.round(wanted), SIDE_PANEL_MIN_WIDTH), sidePanelMaxWidth(rowWidth));
}

export function parseSidePanelWidth(raw: string | null): number {
	const n = Number.parseFloat(raw ?? "");
	if (!Number.isFinite(n) || n < SIDE_PANEL_MIN_WIDTH) return SIDE_PANEL_DEFAULT_WIDTH;
	return Math.round(n);
}
