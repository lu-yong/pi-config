/** Test fixtures shared by goal-plan tests. Registers no tests. */

import fs from "node:fs";
import path from "node:path";

import { planPaths } from "./plan.ts";

/** A finished plan: content in every design section and a card for each listed task. */
export function writeFinishedPlan(cwd: string, slug: string, tasks = ["task-01", "task-02"]): void {
	const paths = planPaths(cwd, slug);
	fs.writeFileSync(paths.design, [
		"# Plan", "", "## Design", "Use the exporter.", "", "## Story Breakdown", "- Story 1: export", "",
		"## Task Plan", "| Task | Depends on |", "|---|---|", ...tasks.map((task) => `| ${task} | - |`), "",
	].join("\n"));
	for (const task of tasks) fs.writeFileSync(path.join(paths.tasks, `${task}.md`), `# ${task}\nDo it.\n`);
}
