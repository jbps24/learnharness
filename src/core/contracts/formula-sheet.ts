export interface FormulaEntry {
	id: string; // "f1", "f2", … unique within the chat, never reused
	nodeId: string; // plan node
	title: string;
	formulas: string[]; // Markdown, math in $…$
	steps: string[];
	example: { source: string; text: string };
	course?: { file: string; pages?: string }; // absent = the tutor's method
	exams: string[]; // "06.02.2026 A4b"
	kind?: "question"; // absent = recipe
	question?: string;
	answer?: string;
	mark?: "open" | "later";
	markedAt?: number;
	variants?: Array<{ text: string; exam: string }>;
	written?: string; // fingerprint of the text last written
	frozen?: "edited" | "deleted";
}

export interface FormulaSheet {
	path: string;
	enabled: boolean;
	language: "de" | "en";
	started: boolean; // the block was written to `path` once
	nextId: number;
	handled: string[]; // keys of exam questions already collected
	entries: FormulaEntry[];
	error?: "missing" | "failed";
}
