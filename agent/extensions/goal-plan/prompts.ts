/**
 * What the model reads while drafting: the system-prompt section that stays
 * in force for every run of the draft, and the message that starts or feeds
 * it. Pure text.
 */

import path from "node:path";

import { FILE_MUTATION_TOOLS } from "../command-policy/policy.ts";
import { BASH_ADVICE, DRAFTING_TOOLS } from "./guard.ts";
import { planPaths } from "./plan.ts";

/** Anchor edit tools as the prompt names them: every file-mutation tool except the built-ins and the always-blocked transfers. */
const ANCHOR_EDIT_TOOLS = FILE_MUTATION_TOOLS.filter((tool) => !["edit", "write", "copy", "move"].includes(tool));

export function draftingSection(cwd: string, slug: string): string {
	const paths = planPaths(cwd, slug);
	const design = path.relative(cwd, paths.design);
	const tasks = path.relative(cwd, paths.tasks);
	return [
		"[PLAN DRAFTING ACTIVE]",
		`You are drafting an implementation plan. Do not implement it. Output goes to ${design} and ${tasks}/task-NN.md.`,
		"Work through 4 stages. Each stage: analyze -> write -> move on. Ask the user only when key information is missing. Go back a stage if the user changes their mind.",
		"",
		`Stage 1 as-is: read the code. Map the real paths, APIs, data shapes and components involved; list the affected modules. Write it under ## Design in ${design}.`,
		"Stage 2 design: recommend one approach; note the alternatives and why they were rejected. Cover compatibility, rollback and how the result will be verified. Write it under ## Design.",
		"Stage 3 story: split the work into vertical slices, each an end-to-end deliverable: what it delivers, which layers it touches, how it is accepted. Flag single-layer stories. Write them under ## Story Breakdown.",
		`Stage 4 task: break the stories into tasks and mark hard/soft dependencies between them. Write an index table under ## Task Plan, and one card per task in ${tasks}/task-NN.md (goal, files, dependencies, done criteria).`,
		"",
		"Finish: when all stages are written (every section of the design has content, and every task listed under ## Task Plan has its card) and the goal contract is clear, call propose_plan_goal on its own. The user confirms it in a dialog; on confirmation a pi-goal-x goal is created with this plan as its execution blueprint and implementation starts. Put a command pi-goal-x should run before completion only in verificationContract, as Verify command: `...`.",
		"",
		"Tool rules while drafting:",
		`- Files may change only inside ${path.relative(cwd, paths.root)}/. Use write or edit with a plain path there (no leading @, no file: URL); ${ANCHOR_EDIT_TOOLS.join(", ")} pass only with such a path; copy and move are blocked.`,
		`- Bash: ${BASH_ADVICE}`,
		`- Other tools: only ${[...DRAFTING_TOOLS].join(", ")}. Everything else (codemode, web tools, MCP tools, starting subagents) is blocked until the plan is confirmed.`,
	].join("\n");
}

export function draftingStartMessage(topic: string, resumed: boolean): string {
	return resumed
		? ["[PLAN DRAFTING] Continue the current plan with this new input from the user:", topic].join("\n")
		: ["[PLAN DRAFTING] Start a new plan for this topic, beginning with stage 1:", topic].join("\n");
}
