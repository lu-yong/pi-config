import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

import {
	collectSessionMetrics,
	createSessionStateCache,
	formatCacheHitRate,
	formatContextBar,
	formatCount,
	formatCwd,
	formatElapsed,
	formatSubagentCost,
	renderFooterLines,
	SUBAGENT_COST_STATUS_KEY,
	type FooterSnapshot,
} from "./format.ts";
import { createGitDiffTracker, parseShortstat, type ExecResult } from "./git-diff.ts";
import minimalFooter from "./index.ts";

const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");
const mockTheme = { fg: (_color: string, text: string) => `<dim>${text}</dim>` };

test("formatCwd shortens paths cleanly with ~ for home (including trailing slash)", () => {
	assert.equal(formatCwd("/home/user", "/home/user"), "~");
	assert.equal(formatCwd("/home/user", "/home/user/"), "~");
	assert.equal(formatCwd("/home/user/.pi", "/home/user"), "~/.pi");
	assert.equal(formatCwd("/home/user/work/proj", "/home/user"), "~/work/proj");
	assert.equal(formatCwd("/home/user/work/proj/app", "/home/user"), "~/…/proj/app");
	assert.equal(formatCwd("/home/user/work/proj/app", "/home/user/"), "~/…/proj/app");
	assert.equal(formatCwd("/var/log/nginx/access", "/home/user"), "…/nginx/access");
	assert.equal(formatCwd("/tmp/foo", "/home/user"), "/tmp/foo");
});

test("formatCount formats counts matching pi-footer default style", () => {
	assert.equal(formatCount(0), "0");
	assert.equal(formatCount(999), "999");
	assert.equal(formatCount(1000), "1k");
	assert.equal(formatCount(1250), "1.3k");
	assert.equal(formatCount(200_000), "200k");
	assert.equal(formatCount(1_500_000), "1.5m");
});

test("formatElapsed formats wall-clock durations", () => {
	assert.equal(formatElapsed(undefined, 100_000), "0m");
	assert.equal(formatElapsed(100_000, 100_000), "0m");
	assert.equal(formatElapsed(0, 10_000), "1m");
	assert.equal(formatElapsed(0, 12 * 60_000), "12m");
	assert.equal(formatElapsed(0, 60 * 60_000), "1h");
	assert.equal(formatElapsed(0, 65 * 60_000), "1h 5m");
});

test("formatSubagentCost compacts subagent status text cleanly", () => {
	assert.equal(formatSubagentCost(undefined), undefined);
	assert.equal(formatSubagentCost("   "), undefined);
	assert.equal(formatSubagentCost("\x1b[32m   \x1b[39m"), undefined);
	assert.equal(formatSubagentCost("Subagents: "), undefined);
	assert.equal(formatSubagentCost("Subagents: \uf0d6 $0.0000"), "$0");
	assert.equal(formatSubagentCost("\uf0d6 $0.0000"), "$0");
	assert.equal(formatSubagentCost("Subagents: \uf0d6 $0.0042"), "<$0.01");
	assert.equal(formatSubagentCost("Subagents: \uf0d6 $0.0234"), "$0.02");
	assert.equal(formatSubagentCost("$\x1b[32m0.0234\x1b[39m"), "$0.02");
	assert.equal(formatSubagentCost("Total: 💵 $205.0871"), "$205.09");
	assert.equal(formatSubagentCost("Subagents: $1,234.567"), "$1234.57");
	assert.equal(formatSubagentCost("Subagents: n/a"), "n/a");
	assert.equal(formatSubagentCost("Subagents: very-long-custom-label"), "very-long-c…");
});

test("formatContextBar always renders 16-char bar and switches colors at 70%/90%", () => {
	const empty = formatContextBar(undefined, 200_000);
	assert.equal(empty.text, "[░░░░░░░░░░░░░░░░] 0/200k (0%)");
	assert.equal(empty.color, "blue");

	const noMax = formatContextBar(undefined, undefined);
	assert.equal(noMax.text, "[░░░░░░░░░░░░░░░░] 0/0 (0%)");
	assert.equal(noMax.color, "blue");

	const normal = formatContextBar(50_000, 200_000);
	assert.equal(normal.text, "[████░░░░░░░░░░░░] 50k/200k (25%)");
	assert.equal(normal.color, "blue");

	const warn = formatContextBar(140_000, 200_000);
	assert.equal(warn.text, "[███████████░░░░░] 140k/200k (70%)");
	assert.equal(warn.color, "yellow");

	const danger = formatContextBar(180_000, 200_000);
	assert.equal(danger.text, "[██████████████░░] 180k/200k (90%)");
	assert.equal(danger.color, "red");

	const overflow = formatContextBar(250_000, 200_000);
	assert.equal(overflow.text, "[████████████████] 250k/200k (100%)");
	assert.equal(overflow.color, "red");
});

test("collectSessionMetrics and createSessionStateCache compute and cache on O(1) keys", () => {
	const branch = [
		{ timestamp: "2026-12-19T10:00:00Z", message: { role: "user" } },
		{
			timestamp: "2026-12-19T10:01:00Z",
			message: {
				role: "assistant",
				usage: { input: 200, output: 100, cacheRead: 800, cacheWrite: 0 },
			},
		},
	];
	const metrics = collectSessionMetrics(branch);
	assert.equal(metrics.inputTokens, 200);
	assert.equal(metrics.outputTokens, 100);
	assert.equal(metrics.cacheReadTokens, 800);
	assert.equal(formatCacheHitRate(metrics), "80.0%");
	assert.equal(metrics.firstTimestampMs, Date.parse("2026-12-19T10:00:00Z"));

	let computeCalls = 0;
	const cache = createSessionStateCache();
	const model = { id: "m1" };
	const first = cache.get("s1", "leaf1", model, () => {
		computeCalls += 1;
		return { metrics, contextTokens: 1000, contextMaxTokens: 200_000 };
	});
	const second = cache.get("s1", "leaf1", model, () => {
		computeCalls += 1;
		return { metrics, contextTokens: 1000, contextMaxTokens: 200_000 };
	});
	assert.equal(first, second);
	assert.equal(computeCalls, 1);

	cache.get("s1", "leaf2", model, () => {
		computeCalls += 1;
		return { metrics, contextTokens: 2000, contextMaxTokens: 200_000 };
	});
	assert.equal(computeCalls, 2);
});

test("renderFooterLines renders git repo, non-git dir, sanitized statuses, and narrow widths", () => {
	const base: FooterSnapshot = {
		cwd: "/home/user/.pi",
		home: "/home/user",
		gitBranch: "main",
		gitDiff: { insertions: 12, deletions: 3 },
		metrics: {
			inputTokens: 1200,
			outputTokens: 345,
			cacheReadTokens: 4800,
			cacheWriteTokens: 0,
			firstTimestampMs: 0,
		},
		nowMs: 12 * 60_000,
		modelId: "desktop/group/glm",
		thinkingLevel: "medium",
		contextTokens: 150_000,
		contextMaxTokens: 200_000,
		extensionStatuses: new Map([
			["z-status", "subagents:\n$0.02\t(2)"],
			["a-status", "  readonly  "],
			["blank", " \n\t "],
		]),
	};

	assert.deepEqual(renderFooterLines(base, 0, mockTheme as never), []);

	const lines = renderFooterLines(base, 120, mockTheme as never);
	assert.equal(lines.length, 3);
	assert.ok(visibleWidth(lines[0]!) <= 120);
	assert.ok(visibleWidth(lines[1]!) <= 120);

	const plain1 = stripAnsi(lines[0]!);
	assert.match(plain1, /~\/\.pi • .* main • .* \(\+12,-3\)/);
	assert.match(plain1, /↑1\.2k ↓345 • .* 80\.0% • .* 12m$/);

	const plain2 = stripAnsi(lines[1]!);
	assert.match(plain2, /desktop\/group\/glm • .* medium/);
	assert.match(plain2, /\[████████████░░░░\] 150k\/200k \(75%\)$/);
	assert.match(lines[1]!, /\x1b\[33m/);

	assert.equal(lines[2], "<dim>readonly</dim> <dim>subagents: $0.02 (2)</dim>");
	assert.ok(!lines[2]!.includes("\n"));

	// Narrow terminal respects width bound
	const narrow = renderFooterLines(base, 30, mockTheme as never);
	for (const line of narrow) {
		assert.ok(visibleWidth(line) <= 30);
	}

	// Outside git repo: hides git-branch and git-diff
	const nonGitLines = renderFooterLines(
		{ ...base, gitBranch: null, extensionStatuses: new Map() },
		120,
		mockTheme as never,
	);
	assert.equal(nonGitLines.length, 2);
	const nonGitPlain1 = stripAnsi(nonGitLines[0]!);
	assert.doesNotMatch(nonGitPlain1, /main|\(\+12,-3\)/);

	// subagent_cost is folded into line 1 right block and excluded from line 3
	const withSubagentOnly = renderFooterLines(
		{
			...base,
			extensionStatuses: new Map([[SUBAGENT_COST_STATUS_KEY, "Subagents: \uf0d6 $205.0871"]]),
		},
		120,
		mockTheme as never,
	);
	assert.equal(withSubagentOnly.length, 2);
	assert.match(stripAnsi(withSubagentOnly[0]!), /12m • \uf0d6 \$205\.09$/);
	assert.match(withSubagentOnly[0]!, /\x1b\[32m\uf0d6 \$205\.09\x1b\[39m/);

	// Other extension statuses still render on line 3 without duplicating subagent_cost
	const withSubagentAndOther = renderFooterLines(
		{
			...base,
			extensionStatuses: new Map([
				[SUBAGENT_COST_STATUS_KEY, "Subagents: \uf0d6 $0.0000"],
				["readonly", "readonly"],
			]),
		},
		120,
		mockTheme as never,
	);
	assert.equal(withSubagentAndOther.length, 3);
	assert.match(stripAnsi(withSubagentAndOther[0]!), /12m • \uf0d6 \$0$/);
	assert.equal(withSubagentAndOther[2], "<dim>readonly</dim>");

	// Narrow terminal with subagent_cost stays within width bound
	const narrowWithSubagent = renderFooterLines(
		{
			...base,
			extensionStatuses: new Map([[SUBAGENT_COST_STATUS_KEY, "Subagents: \uf0d6 $205.0871"]]),
		},
		30,
		mockTheme as never,
	);
	assert.equal(narrowWithSubagent.length, 2);
	for (const line of narrowWithSubagent) {
		assert.ok(visibleWidth(line) <= 30);
	}
});

test("parseShortstat parses git diff --shortstat output", () => {
	assert.deepEqual(
		parseShortstat(" 3 files changed, 42 insertions(+), 7 deletions(-)\n"),
		{ insertions: 42, deletions: 7 },
	);
	assert.deepEqual(parseShortstat(" 1 file changed, 5 insertions(+)\n"), {
		insertions: 5,
		deletions: 0,
	});
	assert.deepEqual(parseShortstat(""), { insertions: 0, deletions: 0 });
});

test("createGitDiffTracker deduplicates in-flight calls and drops stale callbacks on invalidate", async () => {
	let clock = 1000;
	let calls = 0;
	const resolvers: Array<(result: ExecResult) => void> = [];
	const tracker = createGitDiffTracker(
		() => {
			calls += 1;
			return new Promise((resolve) => {
				resolvers.push(resolve);
			});
		},
		{ ttlMs: 5000, now: () => clock },
	);

	let notifications = 0;
	const onChange = () => {
		notifications += 1;
	};

	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });
	// Second call while in-flight does not spawn another process
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });
	assert.equal(calls, 1);

	// Invalidate while first call is still in flight -> next get() spawns a fresh call
	tracker.invalidate();
	tracker.get("/repo", onChange);
	assert.equal(calls, 2);

	// Stale first promise resolves -> must be ignored
	resolvers[0]!({ stdout: " 1 file changed, 99 insertions(+)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 0);
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });

	// Fresh second promise resolves -> updates cache and notifies once
	resolvers[1]!({ stdout: " 1 file changed, 4 insertions(+), 2 deletions(-)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 1);
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 4, deletions: 2 });
	assert.equal(calls, 2);

	// After TTL with same output: fetches once, does NOT notify again
	clock += 6000;
	tracker.get("/repo", onChange);
	assert.equal(calls, 3);
	resolvers[2]!({ stdout: " 1 file changed, 4 insertions(+), 2 deletions(-)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 1);
});

test("minimalFooter registers setFooter without touching setEditorComponent and caches getBranch", () => {
	const handlers = new Map<string, (...args: unknown[]) => void>();
	let setFooterCalled = 0;
	let setEditorCalled = 0;
	let execCalled = 0;
	let getBranchCalled = 0;

	minimalFooter({
		on(event: string, fn: (...args: unknown[]) => void) {
			handlers.set(event, fn);
		},
		getThinkingLevel: () => "medium",
		exec: async () => {
			execCalled += 1;
			return { stdout: "", code: 0 };
		},
	} as never);

	let rendered: string[] = [];
	const ctx = {
		hasUI: true,
		cwd: "/tmp/non-git",
		model: { id: "desktop/group/glm-flash", reasoning: true, contextWindow: 128_000 },
		getContextUsage: () => undefined,
		sessionManager: {
			getSessionId: () => "sess-1",
			getLeafId: () => "leaf-1",
			getBranch: () => {
				getBranchCalled += 1;
				return [];
			},
		},
		ui: {
			setFooter(
				factory:
					| ((
							tui: unknown,
							theme: unknown,
							data: unknown,
					  ) => { render(w: number): string[]; dispose?(): void })
					| undefined,
			) {
				setFooterCalled += 1;
				if (!factory) return;
				const comp = factory(
					{ requestRender() {} },
					mockTheme,
					{
						getGitBranch: () => null,
						getExtensionStatuses: () => new Map(),
						onBranchChange: () => () => {},
					},
				);
				rendered = comp.render(100);
				// Second render with same session/leaf/model hits O(1) cache
				comp.render(100);
				comp.dispose?.();
			},
			setEditorComponent() {
				setEditorCalled += 1;
			},
		},
	};

	handlers.get("session_start")?.({}, ctx);
	assert.equal(setFooterCalled, 1);
	assert.equal(setEditorCalled, 0);
	assert.equal(execCalled, 0);
	assert.equal(getBranchCalled, 1);
	assert.equal(rendered.length, 2);
	assert.match(stripAnsi(rendered[1]!), /\[░░░░░░░░░░░░░░░░\] 0\/128k \(0%\)$/);
});
