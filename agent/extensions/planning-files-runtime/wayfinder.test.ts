import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { finishWayfinderMap, readWayfinderHandoff, type TaskmdExec } from "./wayfinder.ts";

function makeTempDir(t: test.TestContext): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "wayfinder-test-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	return root;
}

function writeFile(filePath: string, content = "---\nid: \"001\"\ntitle: \"Wayfinder: Demo\"\ntags: [\"wayfinder:map\"]\nstatus: in-progress\n---\n## Destination\nDemo\n"): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, "utf8");
}

function makeDir(dirPath: string): void {
	fs.mkdirSync(dirPath, { recursive: true });
}

describe("readWayfinderHandoff", () => {
	test("reports missing workspace without blaming taskmd when no misplaced files exist", async (t) => {
		const cwd = makeTempDir(t);
		await assert.rejects(
			() => readWayfinderHandoff(cwd, ""),
			(error: Error) => {
				assert.match(error.message, /No Wayfinder workspace at .*\.pi\/wayfinder\/tickets/);
				assert.match(error.message, /\/wayfinder init or \/wayfinder chart/);
				assert.doesNotMatch(error.message, /taskmd is installed/i);
				return true;
			},
		);
	});

	test("finds misplaced Wayfinder files in parent directories (1 and 2 levels up)", async (t) => {
		const grandParent = makeTempDir(t);
		const parent = path.join(grandParent, "repo");
		const cwd = path.join(parent, "packages/app");
		makeDir(cwd);
		writeFile(path.join(parent, ".pi/wayfinder/tickets/001.md"));
		writeFile(path.join(grandParent, ".pi/wayfinder/tickets/002.md"));

		await assert.rejects(
			() => readWayfinderHandoff(cwd, ""),
			(error: Error) => {
				assert.match(error.message, /No Wayfinder workspace at/);
				assert.ok(error.message.includes("../../.pi/wayfinder/tickets"));
				assert.ok(error.message.includes("../../../.pi/wayfinder/tickets"));
				assert.match(error.message, /Move them into .* \(or run Pi in that directory\)/);
				return true;
			},
		);
	});

	test("finds misplaced Wayfinder files in 1-level and 3-level subdirs, and bounds depth at 3", async (t) => {
		const cwd = makeTempDir(t);
		writeFile(path.join(cwd, "app/.pi/wayfinder/tickets/001.md"));
		writeFile(path.join(cwd, "a/b/c/.pi/wayfinder/tickets/002.md"));
		writeFile(path.join(cwd, "a/b/c/d/.pi/wayfinder/tickets/003.md"));

		await assert.rejects(
			() => readWayfinderHandoff(cwd, ""),
			(error: Error) => {
				assert.ok(error.message.includes("app/.pi/wayfinder/tickets"));
				assert.ok(error.message.includes("a/b/c/.pi/wayfinder/tickets"));
				assert.ok(!error.message.includes("a/b/c/d/.pi/wayfinder/tickets"));
				return true;
			},
		);
	});

	test("finds markdown files placed directly under .pi/wayfinder/ without /tickets/", async (t) => {
		const cwd = makeTempDir(t);
		writeFile(path.join(cwd, ".pi/wayfinder/001.md"));

		await assert.rejects(
			() => readWayfinderHandoff(cwd, ""),
			(error: Error) => {
				assert.match(error.message, /Found Wayfinder files at: \.pi\/wayfinder\b/);
				return true;
			},
		);
	});

	test("ignores empty dirs, noisy dirs, and symlink cycles, and caps reported candidates at 5", async (t) => {
		const parent = makeTempDir(t);
		const cwd = path.join(parent, "work");
		makeDir(cwd);

		// Empty parent & subdir tickets directories must be ignored.
		makeDir(path.join(parent, ".pi/wayfinder/tickets"));
		makeDir(path.join(cwd, "empty-sub/.pi/wayfinder/tickets"));

		// Ignored directories: node_modules, .git, dist, hidden dir.
		writeFile(path.join(cwd, "node_modules/pkg/.pi/wayfinder/tickets/001.md"));
		writeFile(path.join(cwd, ".git/work/.pi/wayfinder/tickets/001.md"));
		writeFile(path.join(cwd, "dist/out/.pi/wayfinder/tickets/001.md"));
		writeFile(path.join(cwd, ".hidden/sub/.pi/wayfinder/tickets/001.md"));

		// Symlink cycle must not hang or leak entries.
		const sub = path.join(cwd, "sub");
		makeDir(sub);
		fs.symlinkSync(cwd, path.join(sub, "loop"), "dir");

		// 7 misplaced subdirs -> cap display at 5 with (+2 more).
		for (let i = 1; i <= 7; i++) {
			writeFile(path.join(cwd, `pkg-${i}/.pi/wayfinder/tickets/001.md`));
		}

		await assert.rejects(
			() => readWayfinderHandoff(cwd, ""),
			(error: Error) => {
				assert.ok(!error.message.includes("node_modules"));
				assert.ok(!error.message.includes(".git"));
				assert.ok(!error.message.includes("dist"));
				assert.ok(!error.message.includes(".hidden"));
				assert.ok(!error.message.includes("empty-sub"));
				for (let i = 1; i <= 5; i++) {
					assert.ok(error.message.includes(`pkg-${i}/.pi/wayfinder/tickets`));
				}
				assert.ok(!error.message.includes("pkg-6/.pi/wayfinder/tickets"));
				assert.ok(error.message.includes("(+2 more)"));
				return true;
			},
		);
	});

	test("reports missing taskmd binary when workspace directory exists", async (t) => {
		const cwd = makeTempDir(t);
		makeDir(path.join(cwd, ".pi/wayfinder/tickets"));

		const missingBinary: TaskmdExec = async () => {
			throw Object.assign(new Error("spawn taskmd ENOENT"), { code: "ENOENT" });
		};

		await assert.rejects(
			() => readWayfinderHandoff(cwd, "", missingBinary),
			/taskmd is not installed or not on PATH\./,
		);
	});

	test("reports misplaced workspace when current workspace exists but taskmd list is empty", async (t) => {
		const parent = makeTempDir(t);
		const cwd = path.join(parent, "child");
		makeDir(path.join(cwd, ".pi/wayfinder/tickets"));
		writeFile(path.join(parent, ".pi/wayfinder/tickets/001.md"));
		writeFile(path.join(cwd, "sub/.pi/wayfinder/tickets/002.md"));

		const emptyList: TaskmdExec = async () => ({ stdout: "[]", stderr: "" });

		await assert.rejects(
			() => readWayfinderHandoff(cwd, "", emptyList),
			(error: Error) => {
				assert.match(error.message, /No Wayfinder Map in .*\.pi\/wayfinder\/tickets/);
				assert.ok(error.message.includes("../.pi/wayfinder/tickets"));
				assert.ok(error.message.includes("sub/.pi/wayfinder/tickets"));
				return true;
			},
		);
	});

	test("does not report misplaced dirs when a Map exists in cwd but requested mapName does not match", async (t) => {
		const parent = makeTempDir(t);
		const cwd = path.join(parent, "child");
		makeDir(path.join(cwd, ".pi/wayfinder/tickets"));
		writeFile(path.join(parent, ".pi/wayfinder/tickets/001.md"));

		const oneMap: TaskmdExec = async () => ({
			stdout: JSON.stringify([
				{
					id: "001",
					title: "Wayfinder: Existing",
					status: "in-progress",
					tags: ["wayfinder:map"],
					file_path: "001.md",
				},
			]),
			stderr: "",
		});

		await assert.rejects(
			() => readWayfinderHandoff(cwd, "Wayfinder: Other", oneMap),
			(error: Error) => {
				assert.equal(error.message, "No matching active or completed Wayfinder Map.");
				return true;
			},
		);
	});

	test("falls back when --worktree-scope is unsupported and finishWayfinderMap updates in-progress Maps only", async (t) => {
		const cwd = makeTempDir(t);
		const ticketsDir = path.join(cwd, ".pi/wayfinder/tickets");
		writeFile(
			path.join(ticketsDir, "001.md"),
			"---\nid: \"001\"\ntitle: \"Wayfinder: Alpha\"\ntags: [\"wayfinder:map\"]\nstatus: in-progress\n---\n## Destination\nShip alpha\n## Not Yet Specified\n无\n",
		);

		const calls: string[][] = [];
		const legacyTaskmd: TaskmdExec = async (args) => {
			calls.push(args);
			if (args.includes("--worktree-scope")) {
				throw Object.assign(new Error("unknown flag"), { stderr: "Error: unknown flag: --worktree-scope" });
			}
			if (args.includes("list")) {
				return {
					stdout: JSON.stringify([
						{
							id: "001",
							title: "Wayfinder: Alpha",
							status: "in-progress",
							tags: ["wayfinder:map"],
							file_path: "001.md",
						},
					]),
					stderr: "",
				};
			}
			if (args.includes("get")) {
				const status = calls.some(c => c.includes("set")) ? "completed" : "in-progress";
				return {
					stdout: JSON.stringify({
						id: "001",
						title: "Wayfinder: Alpha",
						status,
						tags: ["wayfinder:map"],
						file_path: "001.md",
					}),
					stderr: "",
				};
			}
			return { stdout: "", stderr: "" };
		};

		const handoff = await readWayfinderHandoff(cwd, "", legacyTaskmd);
		assert.deepEqual(handoff, {
			mapId: "001",
			active: true,
			topic: "Wayfinder: Alpha\n\n## Destination\nShip alpha",
		});

		await finishWayfinderMap(cwd, "001", legacyTaskmd);
		assert.ok(calls.some(c => c.includes("set") && c.includes("--task-id") && c.includes("001") && c.includes("completed")));

		const countBefore = calls.length;
		await finishWayfinderMap(cwd, "001", legacyTaskmd);
		const callsAfter = calls.slice(countBefore);
		assert.equal(callsAfter.some(c => c.includes("set")), false);
	});
});
