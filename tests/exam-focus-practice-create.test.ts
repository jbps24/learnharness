import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exam-focus-practice-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { newMessageId } = await import("../src/core/native-messages.ts");
const chatsRoute = await import("../app/api/chats/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

async function createPractice(propositions: Array<{ id: string; name: string; statement: string }>) {
	const req = new Request("http://localhost/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			title: "Practice session",
			kind: "practice",
			graphContext: { propositions },
		}),
	});
	const res = await chatsRoute.POST(req);
	assert.equal(res.status, 200);
	return (await res.json()) as { id: string; title: string };
}

describe("exam focus practice creation", () => {
	// plan 025 part 2: practice creation keeps inherited examFocus even when the lesson has no course files
	it("keeps inherited examFocus when lesson has no course files or proposition methods", async () => {
		const lesson = chatStore.createChat("Linear Algebra");
		chatStore.saveTree(lesson.id, {
			nodes: [{ id: "n1", title: "Eigenvalues" }],
			edges: [],
			version: 1,
		});
		chatStore.setCourseMaterial(lesson.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "derive every formula from first principles",
		});
		const prop = {
			id: "prop_no_files",
			name: "Characteristic polynomial",
			statement: "Eigenvalues are roots of det(A - lambda I).",
			aliases: [],
			createdAt: "2026-11-27T10:00:00.000Z",
			provenance: [{ chatId: lesson.id, messageId: "m1" }],
		};
		graphStore.appendNode(prop);

		const created = await createPractice([{ id: prop.id, name: prop.name, statement: prop.statement }]);
		const material = chatStore.getCourseMaterial(created.id);
		assert.equal(material?.examFocus, "derive every formula from first principles");
	});

	// plan 025 part 2 & owner decision 1: practice creation keeps inherited examFocus alongside course methods
	it("keeps inherited examFocus alongside inherited course files and methods", async () => {
		const lesson = chatStore.createChat("Calculus");
		const taughtMsgId = newMessageId();
		chatStore.saveTree(lesson.id, {
			nodes: [{ id: "n1", title: "Integration by parts" }],
			edges: [],
			version: 1,
		});
		chatStore.saveMessages(lesson.id, [
			{
				id: taughtMsgId,
				role: "assistant",
				content: [{ type: "toolCall", id: "call-explain", name: "explain", arguments: { nodeId: "n1" } }],
				timestamp: 10,
			} as unknown as LhMessage,
		]);
		chatStore.setCourseMaterial(lesson.id, {
			files: [
				{
					path: "/course/calc.pdf",
					addedAt: "2026-11-27T10:00:00.000Z",
					via: "learner",
					binding: true,
					status: "assigned",
				},
			],
			methods: [{ nodeId: "n1", path: "/course/calc.pdf", method: "Use tabular LIATE" }],
			conflicts: [],
			examFocus: "fast computation without calculator",
		});
		const prop = {
			id: "prop_with_files",
			name: "IBP formula",
			statement: "int u dv = uv - int v du",
			aliases: [],
			createdAt: "2026-11-27T10:00:00.000Z",
			provenance: [{ chatId: lesson.id, messageId: taughtMsgId }],
		};
		graphStore.appendNode(prop);

		const created = await createPractice([{ id: prop.id, name: prop.name, statement: prop.statement }]);
		const material = chatStore.getCourseMaterial(created.id);
		assert.equal(material?.examFocus, "fast computation without calculator");
		assert.equal(material?.files.length, 1);
		assert.equal(material?.propositionMethods?.length, 1);
	});

	// plan 025 part 2: practice creation from multiple lessons keeps joined examFocus
	it("keeps joined examFocus when picks come from multiple lessons", async () => {
		const lessonA = chatStore.createChat("Lesson A");
		chatStore.saveTree(lessonA.id, { nodes: [{ id: "a1", title: "Topic A" }], edges: [], version: 1 });
		chatStore.setCourseMaterial(lessonA.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "short proofs",
		});

		const lessonB = chatStore.createChat("Lesson B");
		chatStore.saveTree(lessonB.id, { nodes: [{ id: "b1", title: "Topic B" }], edges: [], version: 1 });
		chatStore.setCourseMaterial(lessonB.id, {
			files: [],
			methods: [],
			conflicts: [],
			examFocus: "numerical examples",
		});

		const propA = {
			id: "prop_multi_a",
			name: "Prop A",
			statement: "Statement A",
			aliases: [],
			createdAt: "2026-11-27T10:00:00.000Z",
			provenance: [{ chatId: lessonA.id, messageId: "ma" }],
		};
		const propB = {
			id: "prop_multi_b",
			name: "Prop B",
			statement: "Statement B",
			aliases: [],
			createdAt: "2026-11-27T10:00:00.000Z",
			provenance: [{ chatId: lessonB.id, messageId: "mb" }],
		};
		graphStore.appendNode(propA);
		graphStore.appendNode(propB);

		const created = await createPractice([
			{ id: propA.id, name: propA.name, statement: propA.statement },
			{ id: propB.id, name: propB.name, statement: propB.statement },
		]);
		const material = chatStore.getCourseMaterial(created.id);
		assert.equal(material?.examFocus, "Lesson A: short proofs\nLesson B: numerical examples");
	});

	// plan 025 part 2: practice creation from a lesson without examFocus or files leaves courseMaterial unset
	it("does not store courseMaterial when lessons have no files, methods, or examFocus", async () => {
		const lesson = chatStore.createChat("Plain Lesson");
		chatStore.saveTree(lesson.id, { nodes: [{ id: "p1", title: "Plain" }], edges: [], version: 1 });
		const prop = {
			id: "prop_plain",
			name: "Plain prop",
			statement: "Plain statement",
			aliases: [],
			createdAt: "2026-11-27T10:00:00.000Z",
			provenance: [{ chatId: lesson.id, messageId: "mp" }],
		};
		graphStore.appendNode(prop);

		const created = await createPractice([{ id: prop.id, name: prop.name, statement: prop.statement }]);
		assert.equal(chatStore.getCourseMaterial(created.id), null);
	});
});
