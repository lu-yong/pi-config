import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { DRAFTING_COMMANDS, FILE_MUTATION_TOOLS } from "../command-policy/policy.ts";
import { DRAFTING_TOOLS, draftingToolRules, gateDraftingToolCall } from "./guard.ts";
import { createPlan, realPlanRoot } from "./plan.ts";

const temp: string[] = [];
afterEach(() => {
	for (const directory of temp.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
	const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goal-plan-guard-")));
	temp.push(cwd);
	fs.mkdirSync(path.join(cwd, "src"));
	fs.writeFileSync(path.join(cwd, "src", "app.ts"), "export {};\n");
	const slug = createPlan(cwd, "p", new Date(2026, 0, 1));
	const dir = path.join(".pi", "plans", slug);
	const gate = (toolName: string, input: unknown) =>
		gateDraftingToolCall({ cwd, slug, toolName, input });
	return { cwd, slug, dir, gate };
}

test("file changes pass only with a path inside the plan directory", () => {
	const { cwd, dir, gate } = fixture();
	assert.equal(gate("write", { path: path.join(dir, "design.md") }), undefined);
	assert.equal(gate("edit", { path: path.join(cwd, dir, "tasks", "task-01.md") }), undefined);
	assert.equal(gate("write", { path: path.join(dir, "tasks", "new", "deep.md") }), undefined, "not yet created subpaths");
	for (const spelling of [`@${path.join(dir, "design.md")}`, `file://${path.join(cwd, dir, "design.md")}`, path.join(dir, "de\u00a0sign.md")]) {
		assert.equal(gate("replace", { path: spelling, remove_from: "a", remove_to: "a", text: "" })?.block, true, `refused: Pi and Hashline resolve ${JSON.stringify(spelling)} differently`);
	}

	const outside = gate("write", { path: "src/app.ts" });
	assert.equal(outside?.block, true);
	assert.ok(outside!.reason.includes(`only allowed inside ${dir}/`));
	assert.equal(gate("write", { path: ".pi/plans/other/design.md" })?.block, true, "another plan");
	assert.equal(gate("edit", { path: `${path.join(cwd, dir)}-escape/x.md` })?.block, true, "sibling prefix");
	assert.equal(gate("edit", { path: path.join(dir, "..", "..", "..", "src", "app.ts") })?.block, true, "dot-dot escape");
	assert.equal(gate("write", { path: "~/x.md" })?.block, true, "home");
});

test("symlinks are resolved: links inside the plan cannot reach outside it", () => {
	const { cwd, dir, gate } = fixture();
	fs.symlinkSync(path.join(cwd, "src"), path.join(cwd, dir, "linked-dir"));
	fs.symlinkSync(path.join(cwd, "src", "app.ts"), path.join(cwd, dir, "linked-file.md"));
	fs.symlinkSync(path.join(cwd, "src", "missing.ts"), path.join(cwd, dir, "dangling.md"));
	assert.equal(gate("write", { path: path.join(dir, "linked-dir", "app.ts") })?.block, true, "directory link");
	assert.equal(gate("write", { path: path.join(dir, "linked-dir", "new.ts") })?.block, true, "new file under a directory link");
	assert.equal(gate("edit", { path: path.join(dir, "linked-file.md") })?.block, true, "file link");
	assert.equal(gate("write", { path: path.join(dir, "dangling.md") })?.block, true, "dangling link");
});

test("a hard-linked file in the plan cannot be written: the write would change the outside name too", () => {
	const { cwd, dir, gate } = fixture();
	const outside = path.join(cwd, "src", "app.ts");
	fs.linkSync(outside, path.join(cwd, dir, "linked.md"));
	assert.equal(gate("write", { path: path.join(dir, "linked.md") })?.block, true);
	assert.equal(gate("edit", { path: path.join(dir, "linked.md") })?.block, true);
	assert.equal(fs.readFileSync(outside, "utf8"), "export {};\n");
	assert.equal(gate("write", { path: path.join(dir, "design.md") }), undefined, "ordinary plan files still pass");

	// A symlink inside the plan to that hard-linked plan file.
	fs.symlinkSync(path.join(cwd, dir, "linked.md"), path.join(cwd, dir, "alias.md"));
	assert.equal(gate("write", { path: path.join(dir, "alias.md") })?.block, true, "symlink to a hard-linked file");
	fs.symlinkSync(path.join(cwd, dir, "design.md"), path.join(cwd, dir, "design-alias.md"));
	assert.equal(gate("write", { path: path.join(dir, "design-alias.md") }), undefined, "a symlink to a plain plan file still passes");
});

test("a plan directory replaced by a link, even one inside the repository, allows no writes", () => {
	const { cwd, slug, dir, gate } = fixture();
	fs.rmSync(path.join(cwd, dir), { recursive: true });
	fs.symlinkSync(path.join(cwd, "src"), path.join(cwd, dir));
	assert.equal(realPlanRoot(cwd, slug), undefined);
	assert.equal(gate("write", { path: path.join(dir, "app.ts") })?.block, true);
	assert.equal(gate("write", { path: "src/app.ts" })?.block, true);
});

test("mutations without a verifiable target are blocked, for every file-mutation tool", () => {
	const { dir, gate } = fixture();
	for (const tool of FILE_MUTATION_TOOLS) assert.equal(gate(tool, { anchor: "abcd" })?.block, true, tool);
	assert.match(gate("replace", { remove_from: "a" })!.reason, /does not name a target/);
	assert.equal(gate("move", { path: path.join(dir, "design.md") })?.block, true, "copy/move are always blocked");
});

test("bash follows the drafting profile: only the listed inspection commands", () => {
	const { gate } = fixture();
	assert.equal(gate("bash", { command: "pwd && ls -la" }), undefined);
	const blocked = gate("bash", { command: "rg --hostname-bin ./x TODO" });
	assert.match(blocked!.reason, /segment `rg --hostname-bin .\/x TODO`/);
	for (const command of DRAFTING_COMMANDS) assert.ok(blocked!.reason.includes(command), command);
	for (const command of ["npm test", "git status", "curl https://example.com", "xxd *.md", "rm -rf src"]) {
		assert.equal(gate("bash", { command })?.block, true, command);
	}
	assert.match(gate("bash", { command: "echo $(whoami)" })!.reason, /could not be parsed/);
});

test("other tools pass only when named in the drafting list", () => {
	const { gate } = fixture();
	for (const tool of DRAFTING_TOOLS) assert.equal(gate(tool, {}), undefined, tool);
	for (const tool of [
		"codemode", "web_search", "fetch_content", "get_search_content", "source_check", "mcp__docs__search",
		"create_goal", "update_goal", "manage_extensions", "agent_spawn", "agent_steer", "custom_deploy",
	]) {
		assert.equal(gate(tool, {})?.block, true, tool);
	}
	assert.match(gate("manage_extensions", { action: "disable" })!.reason, /only tools without side effects/);
});

test("draftingToolRules names the plan directory, allowed tools, anchor edit tools, and drafting bash commands", () => {
	const { cwd, slug, dir } = fixture();
	const rules = draftingToolRules(cwd, slug);
	assert.ok(rules.includes(`${dir}/`));
	for (const tool of DRAFTING_TOOLS) assert.ok(rules.includes(tool), tool);
	for (const command of DRAFTING_COMMANDS) assert.ok(rules.includes(command), command);
	for (const anchorTool of FILE_MUTATION_TOOLS.filter((tool) => !["edit", "write", "copy", "move"].includes(tool))) {
		assert.ok(rules.includes(anchorTool), anchorTool);
	}
	assert.match(rules, /copy and move are blocked/);
});
