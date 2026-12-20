import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
	approvedPlanMessage,
	buildGoalContract,
	createPlan,
	draftingSection,
	draftingStartMessage,
	objectiveMatchesPlan,
	planPaths,
	planProblem,
	planRelativeDir,
	proposalProblem,
	realPlanRoot,
	restoreDraftState,
	settingsChange,
	STATE_ENTRY,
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

test("createPlan makes sortable ASCII slugs, exclusive directories, and distinct same-second names", () => {
	const cwd = makeCwd();
	const now = new Date(2026, 0, 2, 3, 4, 5);
	const first = createPlan(cwd, "导出报表", now);
	const second = createPlan(cwd, "导出报表", now);
	const ascii = createPlan(cwd, "Add CSV export to Reports!", now);
	const mixed = createPlan(cwd, "导出 CSV", now);
	const long = createPlan(cwd, "a".repeat(60), now);
	const trimmedDash = createPlan(cwd, "one two three four five six seven eight nine", now);
	assert.equal(first, "20260102-030405");
	assert.equal(second, "20260102-030405-2");
	assert.equal(ascii, "20260102-030405-add-csv-export-to-reports");
	assert.equal(mixed, "20260102-030405-csv");
	assert.equal(long.length, "20260102-030405-".length + 40);
	assert.ok(!trimmedDash.endsWith("-"));
	const paths = planPaths(cwd, first);
	assert.deepEqual(fs.readdirSync(paths.root), ["design.md"]);
	assert.equal(fs.readFileSync(paths.design, "utf8"), "# 导出报表\n\n## Design\n\n## Story Breakdown\n");
	assert.equal(realPlanRoot(cwd, first), paths.root);
	assert.equal(planRelativeDir(cwd, first), path.join(".pi", "plans", first));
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

test("a plan is finished when its design and story breakdown both have content", () => {
	const cwd = makeCwd();
	const slug = createPlan(cwd, "x", new Date());
	const paths = planPaths(cwd, slug);
	assert.match(planProblem(paths, cwd)!, /no content under: ## Design, ## Story Breakdown/);

	fs.appendFileSync(paths.design, "- Export the report.\n");
	assert.match(planProblem(paths, cwd)!, /no content under: ## Design.$/);

	writeFinishedPlan(cwd, slug);
	assert.equal(planProblem(paths, cwd), undefined);
	fs.appendFileSync(paths.design, "\n## Task Plan\n| task-01 |\n");
	assert.equal(planProblem(paths, cwd), undefined, "older plans can still be confirmed without their task cards");
	fs.rmSync(paths.design);
	assert.match(planProblem(paths, cwd)!, /is missing/);
});

test("drafting state is the latest valid entry on the branch and rejects unsafe slugs", () => {
	const entry = (data: unknown) => ({ type: "custom", customType: STATE_ENTRY, data });
	assert.deepEqual(restoreDraftState([]), { phase: "idle" });
	const drafting = { phase: "drafting", slug: "p1", topic: "t" };
	const confirmed = { phase: "confirmed", slug: "p1", topic: "t", objective: "=== Goal ===" };
	assert.deepEqual(restoreDraftState([entry(drafting)]), drafting);
	assert.deepEqual(restoreDraftState([entry(drafting), entry(confirmed)]), confirmed);
	assert.deepEqual(restoreDraftState([entry(confirmed), entry({ phase: "idle" })]), { phase: "idle" });
	const invalidSlugs = ["", "../src", "a/b", "A", ".hidden", 7].map((slug) => entry({ phase: "drafting", slug, topic: "t" }));
	assert.deepEqual(
		restoreDraftState([entry(drafting), ...invalidSlugs, entry({ phase: "confirmed", slug: "p1", topic: "t" }), entry("junk")]),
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

test("buildGoalContract produces matching objective text, structured fields, and contract warnings", () => {
	const cwd = makeCwd();
	const command = "node -e \"console.log('a  b')\"";
	const contractText = `Verify command: \`${command}\``;
	const contract = buildGoalContract({ ...proposal, objective: "Add CSV\nexport", verificationContract: contractText }, cwd, "p1");
	assert.equal(contract.heading, "=== Goal ===");
	assert.deepEqual(contract.objective.split("\n"), [
		"=== Goal ===",
		"Objective: Add CSV export",
		`Execution blueprint: ${path.join(".pi", "plans", "p1", "design.md")} (Design, Story Breakdown). Read it before starting and follow its implementation order and acceptance criteria. If the plan has multiple milestones worth tracking and goal tasks are enabled, use set_goal_tasks to propose them from the plan before editing code.`,
		"Success criteria: Download works; Tests pass",
		"Boundaries: out of scope: PDF export",
		"Constraints: No new dependencies",
		`Verification contract: ${contractText}`,
		"If blocked: Stop and ask",
	]);
	assert.deepEqual(
		contract.fields.map((field) => field.label),
		["Objective", "Execution blueprint", "Success criteria", "Boundaries", "Constraints", "Verification contract", "If blocked"],
	);
	assert.deepEqual(contract.warnings, [
		`pi-goal-x will run this command itself before the completion audit:\n  ${command}`,
	]);

	const disabled = buildGoalContract({ ...proposal, verificationContract: contractText }, cwd, "p1", true);
	assert.ok(!disabled.objective.includes("Verification contract"));
	assert.deepEqual(disabled.warnings, [
		`Completion contracts are disabled in pi-goal-x (disableContracts): the verification contract is left out and this command will not run:\n  ${command}`,
	]);

	const plain = buildGoalContract(proposal, cwd, "p1");
	assert.ok(!plain.objective.includes("Verification contract"));
	assert.deepEqual(plain.warnings, []);
});

test("objectiveMatchesPlan matches current and legacy blueprint wording", () => {
	const cwd = makeCwd();
	const contract = buildGoalContract(proposal, cwd, "p1");
	assert.equal(objectiveMatchesPlan(contract.objective, cwd, "p1"), true);
	const legacy = contract.objective.replace(/\(Design, Story Breakdown\).*/, "(Design, Story Breakdown, Task Plan) and the task cards in tasks/.");
	assert.equal(objectiveMatchesPlan(legacy, cwd, "p1"), true);
	assert.equal(objectiveMatchesPlan(contract.objective, cwd, "p2"), false);
	assert.equal(objectiveMatchesPlan(undefined, cwd, "p1"), false);
});

test("settingsChange detects objectiveMaxChars overflow and disableContracts drift", () => {
	assert.equal(settingsChange({ contractsDisabled: false, objectiveMaxChars: 500 }, { contractsDisabled: false, objectiveMaxChars: 500 }, "short"), undefined);
	assert.match(settingsChange({ contractsDisabled: false }, { contractsDisabled: false, objectiveMaxChars: 4 }, "12345")!, /objectiveMaxChars of 4/);
	assert.match(settingsChange({ contractsDisabled: false }, { contractsDisabled: true }, "short")!, /disableContracts changed/);
	assert.equal(settingsChange(undefined, { contractsDisabled: true }, "short"), undefined);
});

test("draftingSection, draftingStartMessage, and approvedPlanMessage reference the plan design file", () => {
	const cwd = makeCwd();
	const design = path.join(".pi", "plans", "p1", "design.md");
	const section = draftingSection(cwd, "p1", "Tool rules while drafting:\n- custom rule");
	assert.match(section, /\[PLAN DRAFTING ACTIVE\]/);
	assert.ok(section.includes(design));
	assert.ok(section.includes("## Design"));
	assert.ok(section.includes("## Story Breakdown"));
	assert.ok(section.endsWith("Tool rules while drafting:\n- custom rule"));
	assert.match(draftingStartMessage("CSV", false), /Start a new plan[\s\S]*CSV/);
	assert.match(draftingStartMessage("more", true), /Continue the current plan[\s\S]*more/);
	assert.equal(approvedPlanMessage(cwd, "p1"), `Implement the approved plan in ${design}.`);
});
