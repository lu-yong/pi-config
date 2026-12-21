import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

import {
	collectSessionMetrics,
	renderFooterLines,
	type FooterSnapshot,
} from "./format.ts";
import { createGitDiffTracker, type ExecResult } from "./git-diff.ts";
import minimalFooter from "./index.ts";

const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");
const mockTheme = { fg: (_color: string, text: string) => `<dim>${text}</dim>` };

function snapshot(overrides: Partial<FooterSnapshot> = {}): FooterSnapshot {
	return {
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
		extensionStatuses: new Map(),
		...overrides,
	};
}

function renderPlain(overrides: Partial<FooterSnapshot> = {}, width = 160): string[] {
	return renderFooterLines(snapshot(overrides), width, mockTheme as never).map(stripAnsi);
}

test("renderFooterLines shortens cwd cleanly with ~ for home (including trailing slash)", () => {
	for (const [cwd, home, expected] of [
		["/home/user", "/home/user", "~"],
		["/home/user", "/home/user/", "~"],
		["/home/user/.pi", "/home/user", "~/.pi"],
		["/home/user/work/proj", "/home/user", "~/work/proj"],
		["/home/user/work/proj/app", "/home/user", "~/…/proj/app"],
		["/home/user/work/proj/app", "/home/user/", "~/…/proj/app"],
		["/var/log/nginx/access", "/home/user", "…/nginx/access"],
		["/tmp/foo", "/home/user", "/tmp/foo"],
	] as const) {
		const [line1] = renderPlain({ cwd, home, gitBranch: null });
		assert.ok(line1!.startsWith(`\uf07c ${expected} `), `${cwd} -> ${line1}`);
	}
});

test("renderFooterLines formats token counts and elapsed durations through the snapshot", () => {
	for (const [inputTokens, outputTokens, expected] of [
		[0, 999, "↑0 ↓999"],
		[1000, 1250, "↑1k ↓1.3k"],
		[200_000, 1_500_000, "↑200k ↓1.5m"],
	] as const) {
		const [line1] = renderPlain({
			metrics: {
				inputTokens,
				outputTokens,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				firstTimestampMs: undefined,
			},
		});
		assert.ok(line1!.includes(expected), `${expected} missing in ${line1}`);
	}

	for (const [firstTimestampMs, nowMs, expected] of [
		[undefined, 100_000, "0m"],
		[100_000, 100_000, "0m"],
		[0, 10_000, "1m"],
		[0, 12 * 60_000, "12m"],
		[0, 60 * 60_000, "1h"],
		[0, 65 * 60_000, "1h 5m"],
	] as const) {
		const [line1] = renderPlain({
			metrics: {
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				firstTimestampMs,
			},
			nowMs,
		});
		assert.ok(line1!.endsWith(` ${expected}`), `${expected} missing at end of ${line1}`);
	}
});

test("renderFooterLines compacts subagent_cost into line 2 left and keeps other statuses on line 3", () => {
	for (const [raw, expected] of [
		["   ", undefined],
		["\x1b[32m   \x1b[39m", undefined],
		["Subagents: ", undefined],
		["Subagents: \uf0d6 $0.0000", "$0"],
		["\uf0d6 $0.0000", "$0"],
		["Subagents: \uf0d6 $0.0042", "<$0.01"],
		["Subagents: \uf0d6 $0.0234", "$0.02"],
		["$\x1b[32m0.0234\x1b[39m", "$0.02"],
		["Total: 💵 $205.0871", "$205.09"],
		["Subagents: $1,234.567", "$1234.57"],
		["Subagents: n/a", "n/a"],
		["Subagents: very-long-custom-label", "very-long-c…"],
	] as const) {
		const lines = renderFooterLines(
			snapshot({ extensionStatuses: new Map([["subagent_cost", raw]]) }),
			160,
			mockTheme as never,
		);
		assert.equal(lines.length, 2, `raw=${JSON.stringify(raw)}`);
		const plain1 = stripAnsi(lines[0]!);
		assert.match(plain1, /12m$/, `raw=${JSON.stringify(raw)}`);
		assert.ok(!plain1.includes("\uf0d6"), `raw=${JSON.stringify(raw)} -> ${plain1}`);

		const plain2 = stripAnsi(lines[1]!);
		if (expected === undefined) {
			assert.ok(!plain2.includes("\uf0d6"), `raw=${JSON.stringify(raw)} -> ${plain2}`);
			assert.match(plain2, /medium\s+\u{f035b}/u, `raw=${JSON.stringify(raw)} -> ${plain2}`);
		} else {
			assert.ok(
				plain2.startsWith(`\u{f06a9} desktop/group/glm • \u{f0208} medium • \uf0d6 ${expected} `),
				`raw=${JSON.stringify(raw)} -> ${plain2}`,
			);
			assert.ok(lines[1]!.includes(`\x1b[32m\uf0d6 ${expected}\x1b[39m`));
		}
	}

	const withoutThinking = renderFooterLines(
		snapshot({
			thinkingLevel: undefined,
			extensionStatuses: new Map([["subagent_cost", "Subagents: \uf0d6 $0.0234"]]),
		}),
		160,
		mockTheme as never,
	);
	assert.equal(withoutThinking.length, 2);
	assert.match(stripAnsi(withoutThinking[0]!), /12m$/);
	assert.ok(stripAnsi(withoutThinking[1]!).startsWith("\u{f06a9} desktop/group/glm • \uf0d6 $0.02 "));

	const withOther = renderFooterLines(
		snapshot({
			extensionStatuses: new Map([
				["subagent_cost", "Subagents: \uf0d6 $0.0000"],
				["readonly", "readonly"],
			]),
		}),
		120,
		mockTheme as never,
	);
	assert.equal(withOther.length, 3);
	assert.match(stripAnsi(withOther[0]!), /12m$/);
	assert.ok(stripAnsi(withOther[1]!).includes("medium • \uf0d6 $0 "));
	assert.equal(withOther[2], "<dim>readonly</dim>");

	const narrowWithSubagent = renderFooterLines(
		snapshot({
			extensionStatuses: new Map([["subagent_cost", "Subagents: \uf0d6 $205.0871"]]),
		}),
		30,
		mockTheme as never,
	);
	assert.equal(narrowWithSubagent.length, 2);
	for (const line of narrowWithSubagent) {
		assert.ok(visibleWidth(line) <= 30);
	}
});

test("renderFooterLines always renders 16-char context bar and switches colors at 70%/90%", () => {
	for (const [tokens, maxTokens, bar, colorCode] of [
		[undefined, 200_000, "[░░░░░░░░░░░░░░░░] 0/200k (0%)", "\x1b[34m"],
		[undefined, undefined, "[░░░░░░░░░░░░░░░░] 0/0 (0%)", "\x1b[34m"],
		[50_000, 200_000, "[████░░░░░░░░░░░░] 50k/200k (25%)", "\x1b[34m"],
		[140_000, 200_000, "[███████████░░░░░] 140k/200k (70%)", "\x1b[33m"],
		[180_000, 200_000, "[██████████████░░] 180k/200k (90%)", "\x1b[31m"],
		[250_000, 200_000, "[████████████████] 250k/200k (100%)", "\x1b[31m"],
	] as const) {
		const lines = renderFooterLines(
			snapshot({ contextTokens: tokens, contextMaxTokens: maxTokens }),
			160,
			mockTheme as never,
		);
		assert.ok(stripAnsi(lines[1]!).endsWith(bar), `${bar} missing in ${stripAnsi(lines[1]!)}`);
		assert.ok(lines[1]!.includes(colorCode), `${colorCode} missing in ${lines[1]}`);
	}
});

test("collectSessionMetrics computes totals and earliest timestamp for cache hit rate rendering", () => {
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
	assert.deepEqual(metrics, {
		inputTokens: 200,
		outputTokens: 100,
		cacheReadTokens: 800,
		cacheWriteTokens: 0,
		firstTimestampMs: Date.parse("2026-12-19T10:00:00Z"),
	});
	const [line1] = renderPlain({ metrics, nowMs: metrics.firstTimestampMs! + 5 * 60_000 });
	assert.match(line1!, /↑200 ↓100 • .* 80\.0% • .* 5m$/);
});

test("renderFooterLines renders git repo, non-git dir, sanitized statuses, and narrow widths", () => {
	const base = snapshot({
		extensionStatuses: new Map([
			["z-status", "subagents:\n$0.02\t(2)"],
			["a-status", "  readonly  "],
			["blank", " \n\t "],
		]),
	});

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

	const narrow = renderFooterLines(base, 30, mockTheme as never);
	for (const line of narrow) {
		assert.ok(visibleWidth(line) <= 30);
	}

	const nonGitLines = renderFooterLines(
		snapshot({ gitBranch: null, extensionStatuses: new Map() }),
		120,
		mockTheme as never,
	);
	assert.equal(nonGitLines.length, 2);
	assert.doesNotMatch(stripAnsi(nonGitLines[0]!), /main|\(\+12,-3\)/);
});

test("createGitDiffTracker parses shortstat, ignores failed/killed runs, deduplicates in-flight, and drops stale callbacks", async () => {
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
	resolvers[1]!({ stdout: " 3 files changed, 42 insertions(+), 7 deletions(-)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 1);
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 42, deletions: 7 });

	// Insertions-only output updates cache properly
	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[2]!({ stdout: " 1 file changed, 5 insertions(+)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 2);
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 5, deletions: 0 });

	// Same output after TTL does not notify again
	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[3]!({ stdout: " 1 file changed, 5 insertions(+)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, 2);

	// Non-zero exit code and killed run reset diff to 0/0
	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[4]!({ stdout: " 1 file changed, 9 insertions(+)\n", code: 1 });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });

	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[5]!({ stdout: " 1 file changed, 9 insertions(+)\n", code: 0, killed: true });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });

	// Empty stdout keeps 0/0
	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[6]!({ stdout: "", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 0 });

	// Deletions-only output updates cache properly
	clock += 6000;
	tracker.get("/repo", onChange);
	resolvers[7]!({ stdout: " 1 file changed, 3 deletions(-)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 3 });

	// Promise resolving after dispose() does not update cache or notify
	const notifyBeforeDispose = notifications;
	clock += 6000;
	tracker.get("/repo", onChange);
	tracker.dispose();
	resolvers[8]!({ stdout: " 1 file changed, 50 insertions(+)\n", code: 0 });
	await new Promise((r) => setImmediate(r));
	assert.equal(notifications, notifyBeforeDispose);
	assert.deepEqual(tracker.get("/repo", onChange), { insertions: 0, deletions: 3 });
});

// ---- Extension lifecycle harness ----

interface FooterComponent {
	render(width: number): string[];
	invalidate(): void;
	dispose?(): void;
}

function createHarness(initial: {
	hasUI?: boolean;
	branch?: string | null;
	model?: { id: string; reasoning: boolean; contextWindow: number } | undefined;
	thinking?: string;
} = {}) {
	const handlers = new Map<string, (...args: unknown[]) => void>();
	const setFooterCalls: Array<unknown> = [];
	let setEditorCalled = 0;
	let execCalls = 0;
	let getBranchCalls = 0;
	let requestRenderCalls = 0;
	let unsubscribed = 0;
	let branchChangeListener: (() => void) | undefined;

	const hasUI = initial.hasUI ?? true;
	const branch: string | null = initial.branch ?? null;
	let sessionId = "sess-1";
	let leafId: string | null = "leaf-1";
	let model =
		"model" in initial
			? initial.model
			: { id: "desktop/group/glm-flash", reasoning: true, contextWindow: 128_000 };
	let thinkingLevel = initial.thinking ?? "medium";
	const mounted: FooterComponent[] = [];

	minimalFooter({
		on(event: string, fn: (...args: unknown[]) => void) {
			handlers.set(event, fn);
		},
		getThinkingLevel: () => thinkingLevel,
		exec: async () => {
			execCalls += 1;
			return { stdout: ` 1 file changed, ${execCalls} insertions(+)\n`, code: 0 };
		},
	} as never);

	const ctx = {
		get hasUI() {
			return hasUI;
		},
		cwd: "/tmp/repo",
		get model() {
			return model;
		},
		getContextUsage: () => undefined,
		sessionManager: {
			getSessionId: () => sessionId,
			getLeafId: () => leafId,
			getBranch: () => {
				getBranchCalls += 1;
				return [];
			},
		},
		ui: {
			setFooter(factory: ((tui: unknown, theme: unknown, data: unknown) => FooterComponent) | undefined) {
				setFooterCalls.push(factory);
				if (!factory) return;
				const comp = factory(
					{ requestRender: () => { requestRenderCalls += 1; } },
					mockTheme,
					{
						getGitBranch: () => branch,
						getExtensionStatuses: () => new Map(),
						onBranchChange: (cb: () => void) => {
							branchChangeListener = cb;
							return () => { unsubscribed += 1; };
						},
					},
				);
				mounted.push(comp);
			},
			setEditorComponent() {
				setEditorCalled += 1;
			},
		},
	};

	return {
		ctx,
		handlers,
		mounted,
		setFooterCalls,
		get setEditorCalled() { return setEditorCalled; },
		get execCalls() { return execCalls; },
		get getBranchCalls() { return getBranchCalls; },
		get requestRenderCalls() { return requestRenderCalls; },
		get unsubscribed() { return unsubscribed; },
		emit: (event: string) => handlers.get(event)?.({}, ctx),
		triggerBranchChange: () => branchChangeListener?.(),
		setSessionId: (next: string) => { sessionId = next; },
		setLeafId: (next: string | null) => { leafId = next; },
		setModel: (next: typeof model) => { model = next; },
		setThinking: (next: string) => { thinkingLevel = next; },
	};
}

test("session_start with hasUI: false skips setFooter", () => {
	const h = createHarness({ hasUI: false });
	h.emit("session_start");
	assert.equal(h.setFooterCalls.length, 0);
});

test("session_start mounts footer without touching setEditorComponent and caches getBranch on (sessionId, leafId, model)", () => {
	const h = createHarness();
	h.emit("session_start");
	assert.equal(h.setFooterCalls.length, 1);
	assert.equal(h.setEditorCalled, 0);
	assert.equal(h.execCalls, 0);

	const comp = h.mounted[0]!;
	const first = comp.render(100);
	comp.render(100); // cache hit
	assert.equal(h.getBranchCalls, 1);
	assert.equal(first.length, 2);
	assert.match(stripAnsi(first[1]!), /\[░░░░░░░░░░░░░░░░\] 0\/128k \(0%\)$/);

	h.setSessionId("sess-2");
	comp.render(100);
	assert.equal(h.getBranchCalls, 2);

	h.setLeafId("leaf-2");
	comp.render(100);
	assert.equal(h.getBranchCalls, 3);

	h.setModel({ id: "other/model", reasoning: false, contextWindow: 64_000 });
	const afterModel = comp.render(100);
	assert.equal(h.getBranchCalls, 4);
	assert.match(stripAnsi(afterModel[1]!), /other\/model/);
	assert.doesNotMatch(stripAnsi(afterModel[1]!), /medium/);
});

test("model_select mounts before session_start, and resets cache + requests render once mounted", () => {
	const early = createHarness();
	early.emit("model_select");
	assert.equal(early.setFooterCalls.length, 1);
	assert.equal(early.mounted.length, 1);

	const h = createHarness();
	h.emit("session_start");
	h.mounted[0]!.render(100);
	assert.equal(h.getBranchCalls, 1);

	h.emit("model_select");
	assert.equal(h.setFooterCalls.length, 1);
	assert.equal(h.requestRenderCalls, 1);
	h.mounted[0]!.render(100);
	assert.equal(h.getBranchCalls, 2);
});

test("thinking_level_select requests render without resetting cache and reflects new level only when reasoning is true", () => {
	const h = createHarness({ thinking: "low" });
	h.emit("session_start");
	const comp = h.mounted[0]!;
	assert.match(stripAnsi(comp.render(100)[1]!), /low/);
	assert.equal(h.getBranchCalls, 1);

	h.setThinking("high");
	h.emit("thinking_level_select");
	assert.equal(h.requestRenderCalls, 1);
	assert.match(stripAnsi(comp.render(100)[1]!), /high/);
	assert.equal(h.getBranchCalls, 1);

	h.setModel({ id: "non-reasoning", reasoning: false, contextWindow: 128_000 });
	assert.doesNotMatch(stripAnsi(comp.render(100)[1]!), /high/);
});

test("session_tree and session_compact reset cache and request render", () => {
	const h = createHarness();
	h.emit("session_start");
	const comp = h.mounted[0]!;
	comp.render(100);
	assert.equal(h.getBranchCalls, 1);

	h.emit("session_tree");
	assert.equal(h.requestRenderCalls, 1);
	comp.render(100);
	assert.equal(h.getBranchCalls, 2);

	h.emit("session_compact");
	assert.equal(h.requestRenderCalls, 2);
	comp.render(100);
	assert.equal(h.getBranchCalls, 3);
});

test("agent_end and onBranchChange invalidate git diff tracker and request render", async () => {
	const h = createHarness({ branch: "main" });
	h.emit("session_start");
	const comp = h.mounted[0]!;

	comp.render(120);
	await new Promise((r) => setImmediate(r));
	assert.equal(h.execCalls, 1);
	assert.equal(h.getBranchCalls, 1);

	// Cached hit: no new git exec or getBranch
	comp.render(120);
	assert.equal(h.execCalls, 1);
	assert.equal(h.getBranchCalls, 1);

	// agent_end resets session cache and invalidates git diff
	h.emit("agent_end");
	assert.equal(h.requestRenderCalls, 2); // 1 from diff change + 1 from agent_end
	comp.render(120);
	await new Promise((r) => setImmediate(r));
	assert.equal(h.execCalls, 2);
	assert.equal(h.getBranchCalls, 2);

	// onBranchChange invalidates git diff and requests render without resetting session cache
	const beforeBranchRenders = h.requestRenderCalls;
	h.triggerBranchChange();
	assert.equal(h.requestRenderCalls, beforeBranchRenders + 1);
	comp.render(120);
	await new Promise((r) => setImmediate(r));
	assert.equal(h.execCalls, 3);
	assert.equal(h.getBranchCalls, 2);
});

test("session_shutdown cleans up tracker and footer, and tolerates subsequent events and hasUI: false", () => {
	const h = createHarness({ branch: "main" });
	h.emit("session_start");
	h.emit("session_shutdown");
	assert.equal(h.setFooterCalls.length, 2);
	assert.equal(h.setFooterCalls[1], undefined);

	// Subsequent events after shutdown do not throw or trigger renders
	const rendersBefore = h.requestRenderCalls;
	assert.doesNotThrow(() => {
		h.emit("agent_end");
		h.emit("thinking_level_select");
	});
	assert.equal(h.requestRenderCalls, rendersBefore);

	// With hasUI: false, session_shutdown does not call setFooter(undefined)
	const headless = createHarness({ hasUI: false });
	headless.emit("session_shutdown");
	assert.equal(headless.setFooterCalls.length, 0);
});

test("stale footer dispose after re-mount does not clobber the active tracker or render handle", async () => {
	const h = createHarness({ branch: "main" });
	h.emit("session_start");
	const first = h.mounted[0]!;
	h.emit("session_start");
	const second = h.mounted[1]!;

	first.dispose?.();
	assert.equal(h.unsubscribed, 1);

	const rendersBefore = h.requestRenderCalls;
	h.emit("agent_end");
	assert.equal(h.requestRenderCalls, rendersBefore + 1);

	second.render(120);
	await new Promise((r) => setImmediate(r));
	assert.equal(h.execCalls, 1);
	second.dispose?.();
	assert.equal(h.unsubscribed, 2);
});
