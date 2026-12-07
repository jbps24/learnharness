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

Collect two things. For a calculation task: the formulas and the general step-by-step recipe, under newEntries. For a knowledge question (explain, define, name, justify without calculating): the exam's question and a short answer, under newQuestions. Leave out derivations, background, intermediate results and anything the exam does not ask for. If a question is not an exam task, or is a small side question, collect nothing for it. A task with several parts can need several recipes and questions.

The sheet is organised by topic, not by exam. Exams ask the same thing in slightly different ways: keep one entry for it. If an existing entry covers the task, list it under seenAgain instead of writing a new one. If the task also needs something that entry does not say yet (another case, condition, twist or sub-question), add it there as variant: one or two sentences with the difference and what to do or answer. Exam questions differ slightly very often, so compare closely and never drop new information; leave the variant out only when the entry already says it. Merge tasks from the given questions in the same way: one entry whose content covers all of them. Write a new entry only for a different recipe or a different question. When the exam task is already among an entry's references, repeat the reference exactly as written there.

A locked entry was edited by the student and cannot get a variant: if the task adds something important, write a new entry for that addition only. For a removed entry, collect nothing.

For every given question, judge the student's own answer by the model solution and the tutor's reply: right, wrong or unclear. Right means the result and the reasoning asked for are correct; slips in notation don't matter. "I don't know", giving up or a partly wrong answer is wrong. Use unclear when the student skipped the question or wrote about something else. The judgment never changes what you write: entries always hold the correct solution.

Follow the numbered course route, with its notation and order of steps, and give its number as route. Use the tutor's method only when no course route covers the task, and then set route to null. If several routes differ, use the one the tutor's reply follows.

Write steps that work for any numbers. Name the condition when a formula only holds under one. The example is the answered exam task, solved as briefly as possible, with the numbers that matter. Use the correct solution, never the student's mistakes. Check every formula against the model solution and the course route before you submit.

Write a knowledge answer the way it would earn full points in the exam: usually one to three sentences, in the terms of the course material. Write in the language of the lesson. Put all math in $…$.`;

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
			toolDescription: "Submit one result per question, the new recipes and knowledge questions, and the exam references for existing entries. The lists of entries may be empty.",
			parameters: FormulaSubmitSchema,
			fill: (raw) => raw as FormulaSubmit,
			validate: (v) => formulaSubmitProblem(v, { tree: input.tree, routes, entries: input.entries, questions: input.questions }),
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
