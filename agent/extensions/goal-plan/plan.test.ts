import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
	buildGoalObjective,
	createPlan,
	isValidSlug,
	planPaths,
	planProblem,
	planSlug,
	proposalProblem,
	realPlanRoot,
	restoreDraftState,
	STATE_ENTRY,
	verifyCommand,
} from "./plan.ts";
import { writeFinishedPlan } from "./test-fixtures.ts";

const temp: string[] = [];
afterEach(() => {
	for (const directory of temp.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});
const makeCwd = () => {
	const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goal-plan-")));
	temp.push(cwd);
	return cwd;
};

const proposal = {
	objective: "Add CSV export",
	successCriteria: ["Download works", " ", "Tests pass"],
	constraints: ["No new dependencies"],
	outOfScope: ["PDF export"],
	blockerRule: "Stop and ask",
};

test("plan slugs sort by time and keep only ASCII words from the topic", () => {
	const now = new Date(2026, 0, 2, 3, 4, 5);
	assert.equal(planSlug("Add CSV export to Reports!", now), "20260102-030405-add-csv-export-to-reports");
	assert.equal(planSlug("导出 CSV", now), "20260102-030405-csv");
	assert.equal(planSlug("导出报表", now), "20260102-030405");
	assert.equal(planSlug("a".repeat(60), now).length, "20260102-030405-".length + 40);
	assert.ok(!planSlug("one two three four five six seven eight nine", now).endsWith("-"));
	assert.ok(isValidSlug(planSlug("x", now)));
	for (const bad of ["", "../src", "a/b", "A", ".hidden", 7]) assert.equal(isValidSlug(bad), false, String(bad));
});

test("createPlan makes an exclusive directory with a skeleton; same-second plans get distinct directories", () => {
	const cwd = makeCwd();
	const now = new Date(2026, 0, 2, 3, 4, 5);
	const first = createPlan(cwd, "导出报表", now);
	const second = createPlan(cwd, "导出报表", now);
	assert.equal(first, "20260102-030405");
	assert.equal(second, "20260102-030405-2");
	const paths = planPaths(cwd, first);
	assert.ok(fs.statSync(paths.tasks).isDirectory());
	assert.equal(fs.readFileSync(paths.design, "utf8"), "# 导出报表\n\n## Design\n\n## Story Breakdown\n\n## Task Plan\n");
	assert.equal(realPlanRoot(cwd, first), paths.root);
});

test("another process creating .pi, .pi/plans or the same slug first does not fail the plan", () => {
	const cwd = makeCwd();
	const now = new Date(2026, 0, 2, 3, 4, 5);
	// A rival creates .pi, .pi/plans and the first slug right before we do, as a concurrent Pi process would.
	const rivalTargets = new Set([path.join(cwd, ".pi"), path.join(cwd, ".pi", "plans"), path.join(cwd, ".pi", "plans", "20260102-030405-x")]);
	const racing = (target: string) => {
		if (rivalTargets.delete(target)) fs.mkdirSync(target);
		fs.mkdirSync(target);
	};
	const slug = createPlan(cwd, "x", now, racing);
	assert.equal(slug, "20260102-030405-x-2", "the rival took the first slug");
	assert.ok(fs.existsSync(planPaths(cwd, slug).design));

	const hostile = makeCwd();
	assert.throws(
		() => createPlan(hostile, "x", now, (target) => {
			if (target.endsWith(".pi")) fs.symlinkSync(makeCwd(), target);
			fs.mkdirSync(target);
		}),
		/not a plain directory/,
		"a rival link is still refused",
	);
});

test("createPlan refuses a .pi or .pi/plans that is a link, wherever it points", () => {
	const cwd = makeCwd();
	const outside = makeCwd();
	fs.mkdirSync(path.join(cwd, ".pi"));
	fs.symlinkSync(outside, path.join(cwd, ".pi", "plans"));
	assert.throws(() => createPlan(cwd, "x", new Date()), /not a plain directory/);
	assert.deepEqual(fs.readdirSync(outside), [], "nothing is created through the link, not even an empty directory");
	assert.equal(realPlanRoot(cwd, "missing"), undefined);

	const inside = makeCwd();
	fs.mkdirSync(path.join(inside, "src"));
	fs.symlinkSync(path.join(inside, "src"), path.join(inside, ".pi"));
	assert.throws(() => createPlan(inside, "x", new Date()), /not a plain directory/, "a link inside the repository is refused too");
	assert.deepEqual(fs.readdirSync(path.join(inside, "src")), []);
});

test("a plan is finished only with content in every section and a card for every listed task", () => {
	const cwd = makeCwd();
	const slug = createPlan(cwd, "x", new Date());
	const paths = planPaths(cwd, slug);
	assert.match(planProblem(paths, cwd)!, /no content under: ## Design, ## Story Breakdown, ## Task Plan/);

	fs.appendFileSync(paths.design, "Use the exporter.\n");
	assert.match(planProblem(paths, cwd)!, /no content under: ## Design, ## Story Breakdown/, "only the last section has the line");

	writeFinishedPlan(cwd, slug);
	assert.equal(planProblem(paths, cwd), undefined);

	fs.rmSync(path.join(paths.tasks, "task-02.md"));
	assert.match(planProblem(paths, cwd)!, /task-02\.md/);
	fs.writeFileSync(path.join(paths.tasks, "task-02.md"), "# task-02\n");
	assert.match(planProblem(paths, cwd)!, /missing or empty.*task-02\.md/, "a card with only a heading is empty");

	fs.writeFileSync(paths.design, "## Design\nx\n## Story Breakdown\ny\n## Task Plan\nTBD\n");
	assert.match(planProblem(paths, cwd)!, /lists no tasks/);
	fs.rmSync(paths.design);
	assert.match(planProblem(paths, cwd)!, /is missing/);
});

test("drafting state is the latest valid entry on the branch", () => {
	const entry = (data: unknown) => ({ type: "custom", customType: STATE_ENTRY, data });
	assert.deepEqual(restoreDraftState([]), { phase: "idle" });
	const drafting = { phase: "drafting", slug: "p1", topic: "t" };
	const confirmed = { phase: "confirmed", slug: "p1", topic: "t", objective: "=== Goal ===" };
	assert.deepEqual(restoreDraftState([entry(drafting)]), drafting);
	assert.deepEqual(restoreDraftState([entry(drafting), entry(confirmed)]), confirmed);
	assert.deepEqual(restoreDraftState([entry(confirmed), entry({ phase: "idle" })]), { phase: "idle" });
	assert.deepEqual(
		restoreDraftState([entry(drafting), entry({ phase: "drafting", slug: "../../src", topic: "t" }), entry({ phase: "confirmed", slug: "p1", topic: "t" }), entry("junk")]),
		drafting,
		"invalid entries, including unsafe slugs, are skipped",
	);
	assert.deepEqual(restoreDraftState([{ type: "custom", customType: "other", data: drafting }]), { phase: "idle" });
});

test("a proposal needs every contract field, and a verify command only in verificationContract", () => {
	assert.equal(proposalProblem(proposal), undefined);
	assert.equal(
		proposalProblem({ ...proposal, objective: " ", constraints: [" "], blockerRule: "" }),
		"These fields must not be empty: objective, constraints, blockerRule.",
	);
	assert.match(proposalProblem({ ...proposal, constraints: ["e.g. Verify command: `echo hi`"] })!, /belongs in verificationContract only/);
	for (const split of ["Verify\ncommand: `echo hi`", "Verify   command:   `echo hi`", "verify\tcommand:\n`echo hi`"]) {
		assert.match(proposalProblem({ ...proposal, successCriteria: [split] })!, /belongs in verificationContract only/, JSON.stringify(split));
	}
	assert.match(proposalProblem({ ...proposal, verificationContract: "line one\nline two" })!, /single line/);
	assert.equal(proposalProblem({ ...proposal, verificationContract: "Verify command: `npm test`" }), undefined);
});

test("the goal objective uses pi-goal-x's block shape, one line per field, and keeps the contract verbatim", () => {
	const cwd = makeCwd();
	const contract = "Verify command: `node -e \"console.log('a  b')\"`";
	const objective = buildGoalObjective({ ...proposal, objective: "Add CSV\nexport", verificationContract: contract }, cwd, "p1");
	assert.deepEqual(objective.split("\n"), [
		"=== Goal ===",
		"Objective: Add CSV export",
		`Execution blueprint: ${path.join(".pi", "plans", "p1", "design.md")} (Design, Story Breakdown, Task Plan) and the task cards in ${path.join(".pi", "plans", "p1", "tasks")}/. Read them before starting, follow the task dependencies, and update them when the plan changes.`,
		"Success criteria: Download works; Tests pass",
		"Boundaries: out of scope: PDF export",
		"Constraints: No new dependencies",
		`Verification contract: ${contract}`,
		"If blocked: Stop and ask",
	]);
	assert.equal(verifyCommand({ ...proposal, verificationContract: contract }), "node -e \"console.log('a  b')\"", "spaces inside the command survive");
	assert.equal(verifyCommand(proposal), undefined);
	assert.ok(!buildGoalObjective(proposal, cwd, "p1").includes("Verification contract"));
});
