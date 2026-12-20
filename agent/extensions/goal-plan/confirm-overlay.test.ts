import assert from "node:assert/strict";
import { test } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import { type ConfirmChoice, type ConfirmField, confirmGoalProposal, createConfirmOverlayComponent } from "./confirm-overlay.ts";

const CHOICES: ConfirmChoice<"keep" | "clear" | "draft">[] = [
	{ id: "keep", label: "Yes, implement in this session" },
	{ id: "clear", label: "Yes, clear context and implement" },
	{ id: "draft", label: "Keep drafting" },
];

function makeLongContract(): { heading: string; fields: ConfirmField[]; warnings: string[] } {
	const fields: ConfirmField[] = [
		{ label: "Objective", value: "按定稿 D1~D13 和更新后的 S0~S9 计划完成 solution 的 DVB 单前台直播控制重构与常看频道接入，消除可写全局上下文。" },
		{ label: "Execution blueprint", value: ".pi/plans/20261219-074648/design.md (Design, Story Breakdown)." },
	];
	for (let i = 1; i <= 30; i++) {
		fields.push({
			label: `Line ${String(i).padStart(2, "0")}`,
			value: `详细验收条件与约束条款，包含中英文混排和边界检查项 #${i}`,
		});
	}
	return {
		heading: "=== Goal ===",
		fields,
		warnings: ["pi-goal-x will run this command itself before the completion audit:\n  npm test"],
	};
}

test("long plan renders within overlay height, keeps choices visible, and scrolls cleanly", () => {
	let result: "keep" | "clear" | "draft" | undefined;
	let renders = 0;
	const contract = makeLongContract();
	const component = createConfirmOverlayComponent({
		title: "Create this goal and start implementing it?",
		...contract,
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
	assert.equal(result, "clear");
});

test("short plan renders compactly without scrollbar and supports number pick, custom badge, and cancel", () => {
	let result: "keep" | "clear" | "draft" | undefined = "keep";
	const component = createConfirmOverlayComponent({
		badge: " Custom Badge ",
		title: "Create this goal and start implementing it?",
		heading: "=== Goal ===",
		fields: [{ label: "Objective", value: "Ship it." }],
		choices: CHOICES,
		tui: { terminal: { rows: 40 } },
		done: (choice) => { result = choice; },
	});

	const lines = component.render(70);
	// 6 chrome rows + 3 choices + 2 body lines = 11 rows
	assert.equal(lines.length, 11);
	const text = lines.join("\n");
	assert.match(text, /Custom Badge/);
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
	let result: "keep" | "clear" | "draft" | undefined = "keep";
	const component = createConfirmOverlayComponent({
		title: "Create this goal and start implementing it?",
		heading: "=== Goal ===",
		fields: [{ label: "Objective", value: "Ship it." }],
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

test("confirmGoalProposal uses overlay in TUI mode and falls back to select otherwise, returning choice id", async () => {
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
		heading: "=== Goal ===",
		fields: [{ label: "Objective", value: "Ship it." }],
		choices: CHOICES,
	});
	assert.equal(tuiChoice, "clear");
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
		heading: "=== Goal ===",
		fields: [{ label: "Objective", value: "Ship it." }],
		warnings: ["Heads up:\n  npm test"],
		choices: CHOICES,
		signal,
	});
	assert.equal(rpcChoice, "keep");
	assert.equal(
		selectArgs.title,
		"Create this goal and start implementing it?\n\n=== Goal ===\nObjective: Ship it.\n\nHeads up:\n  npm test",
	);
	assert.deepEqual(selectArgs.choices, CHOICES.map((c) => c.label));
	assert.equal(selectArgs.opts.signal, signal);
	assert.equal(selectArgs.opts.blockedKind, "permission");

	// Empty structured body omits trailing blank lines in non-TUI fallback
	await confirmGoalProposal(rpcCtx, {
		title: "Confirm?",
		fields: [],
		choices: CHOICES,
	});
	assert.equal(selectArgs.title, "Confirm?");

	// Pre-aborted signal returns undefined without opening UI
	const aborted = new AbortController();
	aborted.abort();
	const abortedChoice = await confirmGoalProposal(tuiCtx, {
		title: "Create this goal and start implementing it?",
		fields: [],
		choices: CHOICES,
		signal: aborted.signal,
	});
	assert.equal(abortedChoice, undefined);
});

test("styles structured fields and warnings without hardcoded prefix matching", () => {
	const theme = {
		fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
		bg: (color: string, text: string) => `<bg:${color}>${text}</bg:${color}>`,
		bold: (text: string) => `<b>${text}</b>`,
	};
	const component = createConfirmOverlayComponent({
		title: "Confirm?",
		heading: "Custom Heading",
		fields: [
			{ label: "Arbitrary label", value: "Custom value\ncontinuation line" },
			{ label: "Empty", value: "" },
		],
		warnings: ["Arbitrary warning line:\n  npm test"],
		choices: CHOICES,
		theme,
		tui: { terminal: { rows: 30 } },
		done: () => {},
	});
	const output = component.render(80).join("\n");
	assert.ok(output.includes("<accent><b>Custom Heading</b></accent>"));
	assert.ok(output.includes("<accent><b>Arbitrary label:</b></accent> Custom value"));
	assert.ok(output.includes("continuation line"));
	assert.ok(!output.includes("<accent>continuation line"));
	assert.ok(output.includes("<accent><b>Empty:</b></accent>"));
	assert.ok(output.includes("<warning>Arbitrary warning line:</warning>"));
	assert.ok(!output.includes("<warning>  npm test</warning>"));
	assert.ok(output.includes("  npm test"));

	// Verify empty field value is not followed by an extra space in the rendered content line.
	const emptyContent = component.render(80).find((line) => line.includes("Empty:"));
	assert.ok(emptyContent);
	// Between the closing accent tag and the trailing border padding, every character is uniform padding.
	assert.match(emptyContent, /<accent><b>Empty:<\/b><\/accent> +<border>│<\/border>$/);
});

test("respects width invariants on narrow widths, short terminals, ANSI themes, and CRLF values", () => {
	const ansiTheme = {
		fg: (_color: string, text: string) => `\u001b[36m${text}\u001b[0m`,
		bg: (_color: string, text: string) => `\u001b[44m${text}\u001b[0m`,
		bold: (text: string) => `\u001b[1m${text}\u001b[0m`,
	};
	const fourChoices: ConfirmChoice[] = [...CHOICES, { id: "extra", label: "Extra option" }];
	const contract = makeLongContract();
	const crlfFields = contract.fields.map((f) => ({ label: f.label, value: `${f.value}\r\nmore` }));
	const crlfWarnings = contract.warnings.map((w) => w.replace(/\n/g, "\r\n"));

	for (const width of [4, 8, 14, 24, 60]) {
		const component = createConfirmOverlayComponent({
			title: "Create this goal and start implementing it?",
			heading: contract.heading,
			fields: crlfFields,
			warnings: crlfWarnings,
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
