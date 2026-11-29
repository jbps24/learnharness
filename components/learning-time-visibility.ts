export const LEARNING_TIME_HIDDEN_KEY = "lh.learning-time-hidden";

export function readLearningTimeHidden(): boolean {
	try {
		return window.localStorage.getItem(LEARNING_TIME_HIDDEN_KEY) === "1";
	} catch {
		return false;
	}
}

export function writeLearningTimeHidden(hidden: boolean): void {
	try {
		if (hidden) window.localStorage.setItem(LEARNING_TIME_HIDDEN_KEY, "1");
		else window.localStorage.removeItem(LEARNING_TIME_HIDDEN_KEY);
	} catch { /* storage full/denied: the choice lasts for this session only */ }
}
