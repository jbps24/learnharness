export interface ExamNotesSection {
	id: string;
	heading?: string;
	level?: 2 | 3;
	markdown: string;
}

const MARKER_LINE = /^\s*<!--\s*\/?lh:.*-->\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{2,3})\s+(.+?)\s*#*\s*$/;

/** Plan 052: the file as sections for the exam notes view. The chat's own `lh:` marker
 *  lines are dropped; the split is at `##` and `###` outside code fences and `$$` blocks. */
export function examNotesSections(text: string): ExamNotesSection[] {
	const lines = text.split(/\r?\n/).filter((line) => !MARKER_LINE.test(line));
	const sections: ExamNotesSection[] = [];
	let current: { heading?: string; level?: 2 | 3; lines: string[] } = { lines: [] };
	let fence: string | null = null;
	let inMath = false;
	const flush = () => {
		const markdown = current.lines.join("\n").replace(/^\s*\n/, "").trimEnd();
		if (markdown.trim() !== "") {
			sections.push({
				id: `s${sections.length}`,
				...(current.heading !== undefined ? { heading: current.heading, level: current.level } : {}),
				markdown,
			});
		}
	};
	for (const line of lines) {
		const fenceMatch = FENCE.exec(line);
		if (fence !== null) {
			if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) fence = null;
			current.lines.push(line);
			continue;
		}
		if (fenceMatch && !inMath) {
			fence = fenceMatch[1]!;
			current.lines.push(line);
			continue;
		}
		if (line.trim() === "$$") {
			inMath = !inMath;
			current.lines.push(line);
			continue;
		}
		const heading = inMath ? null : HEADING.exec(line);
		if (heading) {
			flush();
			current = { heading: heading[2]!, level: heading[1]!.length === 2 ? 2 : 3, lines: [line] };
			continue;
		}
		current.lines.push(line);
	}
	flush();
	return sections;
}
