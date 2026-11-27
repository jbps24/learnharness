import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { hasUnresolvedQuestion } from "../../core/native-messages.ts";
import { derivePlanStatusesLh } from "../../core/contracts/plan.ts";
import { currentPass, currentPassMessages, passOfferState } from "../../core/passes.ts";
import type { ChatStore } from "../../core/ports.ts";

export interface PassToolContext {
	chatId: string;
	chatStore: ChatStore;
}

const startDetailPassInput = Type.Object({});

const OK1 = "Detail pass offered. End your turn now; the learner chooses in the app.";
const R1 = "This lesson is not in an overview pass.";
const R2 = "A question is still open. Offer the detail pass after it is answered.";
const R3 = "A detail-pass offer is already open.";

/**
 * start_detail_pass — the teacher's end-of-overview offer. SERVER-SIDE.
 * Refused outside an overview pass, with a question open, or while an
 * earlier offer is unanswered.
 */
export function startDetailPassTool(ctx: PassToolContext): Record<string, AgentTool<any>> {
	return {
		start_detail_pass: {
			name: "start_detail_pass",
			label: "start_detail_pass",
			description:
				"Offer the learner the detail pass once every node has had its overview check. First sum up the overview in a few lines of ordinary prose, then call this tool and end your turn. The learner chooses in the app (start the detail pass or keep going in the overview); don't ask them again in prose.",
			parameters: startDetailPassInput,
			execute: serverExecute("start_detail_pass", startDetailPassInput, async () => {
				const refuse = (text: string) => ({ text, details: { ok: false } });
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				if (currentPass(record.messages) !== "overview") return refuse(R1);
				if (record.tree) {
						const statuses = derivePlanStatusesLh(record.tree, currentPassMessages(record.messages));
						const missing = record.tree.nodes.map((n) => n.id).filter((id) => id !== statuses.current && !statuses.visited.has(id));
						if (missing.length > 0) return refuse(`The overview has not reached every node yet: ${missing.join(", ")}.`);
					}
					if (hasUnresolvedQuestion(record.messages)) return refuse(R2);
				if (passOfferState(record.messages)) return refuse(R3);
				return { text: OK1, details: { ok: true } };
			}),
		},
	};
}
