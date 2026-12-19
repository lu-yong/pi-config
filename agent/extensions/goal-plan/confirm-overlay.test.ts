import assert from "node:assert/strict";
import { test } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import { confirmGoalProposal, createConfirmOverlayComponent } from "./confirm-overlay.ts";

const CHOICES = [
	"Yes, implement in this session",
	"Yes, clear context and implement",
	"Keep drafting",
];

function makeLongBody(): string {
	const lines = [
		"=== Goal ===",
		"Objective: 按定稿 D1~D13 和更新后的 S0~S9 计划完成 solution 的 DVB 单前台直播控制重构与常看频道接入，消除可写全局上下文。",
		"Execution blueprint: .pi/plans/20261219-074648/design.md (Design, Story Breakdown).",
	];
	for (let i = 1; i <= 30; i++) {
		lines.push(`Line ${String(i).padStart(2, "0")}: 详细验收条件与约束条款，包含中英文混排和边界检查项 #${i}`);
	}
	lines.push("", "pi-goal-x will run this command itself before the completion audit:", "  npm test");
	return lines.join("\n");
}

test("long plan renders within overlay height, keeps choices visible, and scrolls cleanly", () => {
	let result: string | undefined = "UNSET";
	let renders = 0;
	const component = createConfirmOverlayComponent({
		title: "Create this goal and start implementing it?",
		body: makeLongBody(),
		choices: CHOICES,
		tui: { requestRender: () => { renders++; }, terminal: { rows: 24 } },
		done: (choice) => { result = choice; },
	});

	const width = 76;
	const initial = component.render(width);
	assert.ok(initial.length <= 20, `expected overlay height <= 20 on 24-row terminal, got ${initial.length}`);
	for (const line of initial) {
		assert.equal(visibleWidth(line), width, `line width mismatch: ${JSON.stringify(line)}`);
	}
	const initialText = initial.join("\n");
	assert.match(initialText, /1-\d+ \/ \d+/, "shows scroll range in header");
	assert.match(initialText, /┃/, "shows scrollbar thumb");
	assert.match(initialText, /❯ 1\. Yes, implement in this session/);
	assert.match(initialText, /3\. Keep drafting/);
	assert.match(initialText, /=== Goal ===/);

	// Scroll down one line with j
	component.handleInput("j");
	assert.equal(renders, 1);
	const afterJ = component.render(width).join("\n");
	assert.match(afterJ, /2-\d+ \/ \d+/);
	assert.doesNotMatch(afterJ, /=== Goal ===/);

	// Jump to end with G
	component.handleInput("G");
	const atEnd = component.render(width).join("\n");
	assert.match(atEnd, /npm test/, "end of body is visible after G");
	assert.match(atEnd, /❯ 1\. Yes, implement in this session/, "choices stay pinned at bottom");

	// Jump back to top with g
	component.handleInput("g");
	const backTop = component.render(width).join("\n");
	assert.match(backTop, /=== Goal ===/);

	// Page down / up and mouse wheel
	component.handleInput("\u001b[6~"); // PageDown
	const afterPgDn = component.render(width).join("\n");
	assert.doesNotMatch(afterPgDn, /=== Goal ===/);

	const wheelRes = component.handleMouse({
		type: "wheel",
		button: "none",
		x: 5,
		y: 5,
		screenX: 5,
		screenY: 5,
		width,
		height: initial.length,
		shift: false,
		alt: false,
		ctrl: false,
		wheelDelta: -100,
	});
	assert.deepEqual(wheelRes, { handled: true, render: true });
	assert.match(component.render(width).join("\n"), /=== Goal ===/);

	// Select second choice via arrow down + Enter
	component.handleInput("\u001b[B"); // Down
	component.handleInput("\r"); // Enter
	assert.equal(result, CHOICES[1]);
});

test("short plan renders compactly without scrollbar and supports number pick and cancel", () => {
	let result: string | undefined = "UNSET";
	const component = createConfirmOverlayComponent({
		title: "Create this goal and start implementing it?",
		body: "=== Goal ===\nObjective: Ship it.",
		choices: CHOICES,
		tui: { terminal: { rows: 40 } },
		done: (choice) => { result = choice; },
	});

	const lines = component.render(70);
	// 6 chrome rows + 3 choices + 2 body lines = 11 rows
	assert.equal(lines.length, 11);
	const text = lines.join("\n");
	assert.doesNotMatch(text, /┃/, "no scrollbar when content fits");
	assert.doesNotMatch(text, /PgUp\/PgDn/, "scroll hint omitted when content fits");

	// Pick option 3 with number key, then cancel with Escape
	component.handleInput("3");
	assert.match(component.render(70).join("\n"), /❯ 3\. Keep drafting/);
	component.handleInput("\u001b");
	assert.equal(result, undefined);
});

test("abort signal closes the overlay immediately with undefined", () => {
	const controller = new AbortController();
	let calls = 0;
	let result: string | undefined = "UNSET";
	const component = createConfirmOverlayComponent({
		title: "Create this goal and start implementing it?",
		body: "=== Goal ===\nObjective: Ship it.",
		choices: CHOICES,
		signal: controller.signal,
		done: (choice) => {
			calls++;
			result = choice;
		},
	});

	controller.abort();
	assert.equal(calls, 1);
	assert.equal(result, undefined);

	// Subsequent inputs are ignored after close
	component.handleInput("\r");
	assert.equal(calls, 1);
});

test("confirmGoalProposal uses overlay in TUI mode and falls back to select otherwise", async () => {
	let customOpts: any;
	const tuiCtx: any = {
		mode: "tui",
		ui: {
			custom: async (factory: any, opts: any) => {
				customOpts = opts;
				let resolved: string | undefined;
				const component = factory({ requestRender: () => {}, terminal: { rows: 24 } }, undefined, undefined, (v: any) => {
					resolved = v;
				});
				component.render(80);
				component.handleInput("2");
				component.handleInput("\r");
				component.dispose?.();
				return resolved;
			},
			select: async () => {
				throw new Error("should not call select in TUI mode");
			},
		},
	};

	const tuiChoice = await confirmGoalProposal(tuiCtx, {
		title: "Create this goal and start implementing it?",
		body: "=== Goal ===\nObjective: Ship it.",
		choices: CHOICES,
	});
	assert.equal(tuiChoice, CHOICES[1]);
	assert.equal(customOpts.overlay, true);
	assert.equal(customOpts.overlayOptions.anchor, "center");
	assert.equal(customOpts.blocked.kind, "permission");

	let selectArgs: any;
	const rpcCtx: any = {
		mode: "rpc",
		ui: {
			custom: async () => {
				throw new Error("should not call custom in RPC mode");
			},
			select: async (title: string, choices: string[], opts: any) => {
				selectArgs = { title, choices, opts };
				return choices[0];
			},
		},
	};
	const signal = new AbortController().signal;
	const rpcChoice = await confirmGoalProposal(rpcCtx, {
		title: "Create this goal and start implementing it?",
		body: "=== Goal ===\nObjective: Ship it.",
		choices: CHOICES,
		signal,
	});
	assert.equal(rpcChoice, CHOICES[0]);
	assert.equal(selectArgs.opts.signal, signal);
	assert.equal(selectArgs.opts.blockedKind, "permission");

	// Pre-aborted signal returns undefined without opening UI
	const aborted = new AbortController();
	aborted.abort();
	const abortedChoice = await confirmGoalProposal(tuiCtx, {
		title: "Create this goal and start implementing it?",
		body: "body",
		choices: CHOICES,
		signal: aborted.signal,
	});
	assert.equal(abortedChoice, undefined);
});

test("respects width invariants on narrow widths, short terminals, ANSI themes, and CRLF bodies", () => {
	const ansiTheme = {
		fg: (_color: string, text: string) => `\u001b[36m${text}\u001b[0m`,
		bg: (_color: string, text: string) => `\u001b[44m${text}\u001b[0m`,
		bold: (text: string) => `\u001b[1m${text}\u001b[0m`,
	};
	const fourChoices = [...CHOICES, "Extra option"];
	const crlfBody = makeLongBody().replace(/\n/g, "\r\n");

	for (const width of [4, 8, 14, 24, 60]) {
		const component = createConfirmOverlayComponent({
			title: "Create this goal and start implementing it?",
			body: crlfBody,
			choices: fourChoices,
			tui: { terminal: { rows: 14 } },
			theme: ansiTheme,
			done: () => {},
		});
		const lines = component.render(width);
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= width, `width ${width}: got visibleWidth ${visibleWidth(line)}`);
			assert.equal(line.includes("\r"), false, "no raw CR emitted");
		}
		if (width >= 24) {
			// On a 14-row terminal, maxOverlayRows = min(12, floor(14 * 0.82)) = 11 -> 10 chrome + 1 body = 11 rows
			assert.ok(lines.length <= 11, `expected <= 11 rows on 14-row terminal, got ${lines.length}`);
			assert.match(lines.join("\n"), /4\. Extra option/, "all choices remain visible on short terminal");
		}
	}
});
