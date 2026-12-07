import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";
import type { CourseMaterial, NodeMethod } from "../../core/contracts/course.ts";
import type { PlanTree } from "../../core/contracts/plan.ts";
import type { FormulaEntry } from "../../core/contracts/formula-sheet.ts";
import {
	FormulaSubmitSchema,
	buildFormulaPrompt,
	formulaSubmitProblem,
	type AnsweredExamQuestion,
	type FormulaSubmit,
} from "../../core/formula-collect.ts";
import { runSubmitAgent } from "./submit-agent.ts";

export type FormulaCollector = (input: {
	chatId: string;
	questions: readonly AnsweredExamQuestion[];
	tree: PlanTree;
	material: CourseMaterial;
	entries: readonly FormulaEntry[];
	abortSignal: AbortSignal;
	onUsage?: (usage: Usage, model: string) => void;
}) => Promise<{ value: FormulaSubmit; routes: NodeMethod[] }>;

const FORMULA_COLLECTOR_INSTRUCTIONS = `You maintain a student's formula sheet for a calculation exam. You get exam questions the student has answered, the model solution, the tutor's reply, and the routes the student's own lecture notes and script use.

Collect only what is needed to solve an exam task of this kind: the formulas and the general step-by-step recipe. Leave out derivations, background, intermediate results and anything the task does not need. If a question is not about solving an exam task, or is a small side question, collect nothing for it. Submitting empty lists is a normal result.

One entry is one recipe for one kind of task. If an existing entry already covers the task, do not write a new one: list it under seenAgain with the exam reference. A task with several parts can need several recipes.

Follow the numbered course route, with its notation and order of steps, and give its number as route. Use the tutor's method only when no course route covers the task, and then set route to null. If several routes differ, use the one the tutor's reply follows.

Write steps that work for any numbers. Name the condition when a formula only holds under one. The example is the answered exam task, solved as briefly as possible, with the numbers that matter. Use the correct solution, never the student's mistakes. Check every formula against the model solution and the course route before you submit.

Write in the language of the lesson. Put all math in $…$.`;

export function createFormulaCollector(deps: { engineFor: () => PiEngine | undefined }): FormulaCollector {
	return async (input) => {
		const engine = deps.engineFor();
		if (!engine) throw new Error("No model is configured for collecting formulas.");
		const { prompt, routes } = buildFormulaPrompt({
			questions: input.questions,
			tree: input.tree,
			material: input.material,
			entries: input.entries,
		});
		const value = await runSubmitAgent<FormulaSubmit>({
			role: "formulaCollector",
			chatId: input.chatId,
			toolName: "submit_formulas",
			toolDescription: "Submit the new recipes and the exam references for existing ones. Both lists may be empty.",
			parameters: FormulaSubmitSchema,
			fill: (raw) => raw as FormulaSubmit,
			validate: (v) => formulaSubmitProblem(v, { tree: input.tree, routes, entries: input.entries }),
			systemPrompt: FORMULA_COLLECTOR_INSTRUCTIONS,
			prompt,
			engine,
			signal: input.abortSignal,
			onStep: (usage, model) => input.onUsage?.(usage, model),
			neverSubmitted: "the formula collector never submitted formulas",
			maxTurns: 4,
		});
		return { value, routes };
	};
}
