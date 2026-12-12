import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { CourseMaterial } from "../../core/contracts/course.ts";
import { applyHowILearnChange, type HowILearnChange } from "../../core/how-i-learn-port.ts";
import { healEncodedArguments } from "./heal.ts";

export interface HowILearnToolContext {
	chatId: string;
	chatStore: {
		getChat(id: string): { courseMaterial?: CourseMaterial } | null;
		getCourseMaterial?(id: string): CourseMaterial | null;
	};
}

const howILearnInputObject = Type.Object({
	action: Type.Union([Type.Literal("add"), Type.Literal("change"), Type.Literal("remove")]),
	id: Type.Optional(Type.String()),
	text: Type.Optional(Type.String()),
});

function reply(text: string, details: unknown = null) {
	return { content: [{ type: "text" as const, text }], details };
}

/** Plan 059 part 2: the teacher keeps the learner's global "How I learn" list current. */
export function howILearnTool(ctx: HowILearnToolContext): Record<string, AgentTool<any>> {
	const tool: AgentTool<typeof howILearnInputObject> = {
		name: "how_i_learn",
		label: "how_i_learn",
		description:
			"Keeps the learner's \"How I learn\" list current: general wishes about how they want to be taught and questioned, used in all their sessions. add: a new entry (text). change: replace entry id with text. remove: delete entry id. The learner sees every change in the chat and can edit the list. Write text in English.",
		parameters: howILearnInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, howILearnInputObject) as never,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const off = ctx.chatStore.getChat(ctx.chatId)?.courseMaterial?.howILearnOff === true;
			if (off) return reply("How I learn is switched off in this chat.");
			let change: HowILearnChange;
			if (input.action === "remove") {
				change = { action: "remove", id: input.id ?? "" };
			} else if (input.action === "change") {
				change = { action: "change", id: input.id ?? "", text: input.text ?? "" };
			} else {
				change = { action: "add", text: input.text ?? "" };
			}
			const result = applyHowILearnChange(change);
			if (!result.ok) return reply(result.error);
			const verb = input.action === "add" ? "Added" : input.action === "change" ? "Changed" : "Removed";
			const details: { action: string; id: string; text?: string; previous?: string } = {
				action: input.action,
				id: result.id,
			};
			if (result.newText !== undefined) details.text = result.newText;
			if (result.oldText !== undefined) details.previous = result.oldText;
			return reply(`${verb} ${result.id}.`, details);
		},
	};
	return { how_i_learn: tool };
}
