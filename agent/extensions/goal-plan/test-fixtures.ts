/** Test fixtures shared by goal-plan tests. Registers no tests. */

import fs from "node:fs";

import { planPaths } from "./plan.ts";

/** A finished plan has content under both required headings. */
export function writeFinishedPlan(cwd: string, slug: string): void {
	fs.writeFileSync(planPaths(cwd, slug).design, "# Plan\n\n## Design\nUse the exporter.\n\n## Story Breakdown\n- Export the report.\n");
}
