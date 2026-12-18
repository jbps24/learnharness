export const ANTIGRAVITY_PROVIDER = "antigravity";

/** A retryable turn failure message, not an assistant reply or proof of native settlement. */
export const ANTIGRAVITY_TOOL_REQUEST_UNANSWERED = "Antigravity stopped without replying after requesting a tool LearnHarness couldn’t approve. Ask it to use LearnHarness’s tools, or paste the relevant text.";

export interface AntigravityStatus {
	state: "not-found" | "ready" | "unsupported";
	version: string | null;
}
