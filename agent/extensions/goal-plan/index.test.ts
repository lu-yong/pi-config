import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";

import { GOAL_RPC_REPLY_PREFIX, GOAL_RPC_REQUEST } from "../goal-x-rpc/rpc.ts";
import goalPlan, { PROPOSE_TOOL, START_GOAL_COMMAND } from "./index.ts";
import { STATE_ENTRY } from "./plan.ts";
import { writeFinishedPlan } from "./test-fixtures.ts";

type Handler = (event: any, ctx: any) => Promise<any> | any;

const temp: string[] = [];
afterEach(() => {
	for (const directory of temp.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

type GoalXMode = "answer" | "refuse" | "silent" | "absent";
type Entry = { type: string; customType?: string; data?: unknown; message?: unknown };
type HarnessOptions = {
	choice?: "clear" | "clear-current" | "draft";
	goalX?: GoalXMode;
	objectiveMaxChars?: number;
	disableContracts?: boolean;
	focusedObjective?: string;
	failAfterCreate?: boolean;
	cancelNewSession?: boolean;
	failFreshSession?: "before-persistence" | "after-persistence";
	ephemeral?: boolean;
	storage?: SessionManager;
	cwd?: string;
	agentDir?: string;
	sessionId?: string;
	model?: { provider: string; id: string };
	replacementModel?: { provider: string; id: string };
	thinkingLevel?: string;
	availableModels?: Array<{ provider: string; id: string; auth?: boolean; throwError?: string }>;
	setModelGate?: () => Promise<void>;
};

/**
 * Pi stand-in. Like Pi 1.8.0, a prompt sent while agent_settled is being
 * delivered runs only after every settle handler has returned, and an
 * extension command runs without a model request.
 */
function harness(initial: HarnessOptions = {}) {
	const options = { ...initial };
	const cwd = options.cwd ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goal-plan-adapter-")));
	if (!options.cwd) temp.push(cwd);
	const agentDir = options.agentDir ?? cwd;
	const sessionId = options.sessionId ?? "s1";
	const sessionFile = options.ephemeral ? undefined : options.storage?.getSessionFile() ?? path.join(cwd, `${sessionId}.jsonl`);
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, Handler>();
	const tools = new Map<string, any>();
	const branch: Entry[] = options.storage?.getBranch() ?? [];
	const replacements: Array<{ parent: string; file: string; branch: Entry[]; modelChanges: any[]; thinkingChanges: string[] }> = [];
	const resumed: string[] = [];
	const sent: Array<{ message: any; options: any }> = [];
	const notices: Array<[string, string]> = [];
	const statuses: Array<string | undefined> = [];
	const confirms: Array<{ title: string; choices: string[]; opts: any }> = [];
	const modelChanges: any[] = [];
	const thinkingChanges: string[] = [];
	const events = createEventBus();
	const rpc: any[] = [];
	let goalX: GoalXMode = options.goalX ?? "answer";
	let focusedObjective = options.focusedObjective;
	let snapshotsOnly = false;
	/** Called before a snapshot reply is sent, e.g. to start another run meanwhile. */
	let beforeSnapshotReply: (() => void) | undefined;
	let aborts = 0;
	/** Resolves the confirmation dialog when set; otherwise it answers at once. */
	let confirmGate: Promise<void> | undefined;
	/** Delays the settings RPC reply when set; otherwise it answers at once. */
	let settingsGate: Promise<void> | undefined;
	events.on(GOAL_RPC_REQUEST, (request: any) => {
		rpc.push(request);
		if (goalX === "absent") return;
		if (goalX === "silent" && request.method !== "settings" && !(snapshotsOnly && request.method === "snapshot")) return;
		if (request.method === "settings" && options.objectiveMaxChars === -1) return;
		if (request.method === "settings" && settingsGate) {
			const gate = settingsGate;
			const req = request;
			void gate.then(() => {
				if (goalX === "absent" || options.objectiveMaxChars === -1) return;
				events.emit(`${GOAL_RPC_REPLY_PREFIX}${req.requestId}`, {
					v: 1,
					requestId: req.requestId,
					ok: true,
					data: { effective: { objectiveMaxChars: options.objectiveMaxChars ?? 0, disableContracts: options.disableContracts ?? false } },
				});
			});
			return;
		}
		let reply: object;
		if (request.method === "settings") reply = { ok: true, data: { effective: { objectiveMaxChars: options.objectiveMaxChars ?? 0, disableContracts: options.disableContracts ?? false } } };
		else if (request.method === "snapshot") {
			beforeSnapshotReply?.();
			reply = { ok: true, data: { goal: focusedObjective ? { objective: focusedObjective, status: { code: "running" } } : null } };
		}
		else if (options.failAfterCreate) {
			focusedObjective = undefined;
			reply = { ok: false, error: { code: "failed", message: "snapshot crashed" } };
		} else if (goalX === "refuse") reply = { ok: false, error: { code: "unavailable", message: "refused" } };
		else {
			focusedObjective = request.params.args;
			reply = { ok: true, data: { ok: true, snapshot: { goal: { title: "CSV export", status: { code: "running" } } } } };
		}
		events.emit(`${GOAL_RPC_REPLY_PREFIX}${request.requestId}`, { v: 1, requestId: request.requestId, ...reply });
	});
	let settling = false;
	const deferred: string[] = [];
	const userMessages: Array<{ text: string; options: any }> = [];
	let idle = true;
	const runReplacement = async (storage: SessionManager, reason: "new" | "resume", withSession: (replacement: any) => Promise<void>) => {
		const next = harness({ ...options, cwd, agentDir, storage, sessionId: "s2", goalX, focusedObjective: undefined, model: options.replacementModel });
		await next.event("session_start", { reason });
		await withSession({ sendUserMessage: (text: string) => {
			const [name, ...args] = text.slice(1).split(" ");
			return next.command(name, args.join(" "));
		} });
		rpc.push(...next.rpc);
		notices.push(...next.notices);
		return { branch: next.branch, modelChanges: next.modelChanges, thinkingChanges: next.thinkingChanges };
	};
	const ctx: any = {
		cwd,
		hasUI: true,
		model: options.model,
		modelRegistry: {
			find: (provider: string, id: string) => options.availableModels?.find((m) => m.provider === provider && m.id === id),
		},
		isIdle: () => idle,
		abort: () => { aborts++; },
		sessionManager: { getBranch: () => branch, getSessionId: () => sessionId, getSessionFile: () => sessionFile },
		newSession: async ({ parentSession, setup, withSession }: any) => {
			if (options.cancelNewSession) return { cancelled: true };
			assert.equal(settling, false, "the switch may only run after the settled handlers");
			const storage = SessionManager.create(cwd, cwd, { parentSession });
			const file = storage.getSessionFile()!;
			await event("session_shutdown", { reason: "new", targetSessionFile: file });
			const failure = options.failFreshSession;
			options.failFreshSession = undefined;
			if (failure === "before-persistence") {
				await setup({
					getSessionFile: () => file,
					appendCustomEntry: storage.appendCustomEntry.bind(storage),
					appendMessage: () => {
						const prefix = [storage.getHeader(), ...storage.getEntries()].map((entry) => JSON.stringify(entry)).join("\n");
						fs.writeFileSync(file, `${prefix}\n{`);
						throw new Error("replacement write failed");
					},
				});
			}
			await setup(storage);
			if (failure === "after-persistence") throw new Error("replacement bind failed");
			const nextResult = await runReplacement(storage, "new", withSession);
			replacements.push({ parent: parentSession, file, ...nextResult });
			return { cancelled: false };
		},
		switchSession: async (file: string, { withSession }: any) => {
			resumed.push(file);
			await event("session_shutdown", { reason: "resume", targetSessionFile: file });
			await runReplacement(SessionManager.open(file), "resume", withSession);
			return { cancelled: false };
		},
		ui: {
			notify: (message: string, level: string) => notices.push([message, level]),
			setStatus: (_key: string, text: string | undefined) => statuses.push(text),
			select: async (title: string, choices: string[], opts: any) => {
				confirms.push({ title, choices, opts });
				if (confirmGate) await confirmGate;
				if (options.choice === "clear-current") return choices.find((choice) => choice.includes("follow current session")) ?? choices.find((choice) => choice.startsWith("Yes, clear context"));
				if (options.choice === "clear") return choices.find((choice) => choice.startsWith("Yes, clear context"));
				return options.choice === "draft" ? choices.at(-1) : choices[0];
			},
		},
	};
	const runCommand = async (text: string) => {
		const [name, ...rest] = text.slice(1).split(" ");
		await commands.get(name)!(rest.join(" "), ctx);
	};
	const pi = {
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		registerCommand: (name: string, command: { handler: Handler }) => commands.set(name, command.handler),
		registerTool: (tool: any) => tools.set(tool.name, tool),
		appendEntry: (customType: string, data: unknown) => {
			options.storage?.appendCustomEntry(customType, data);
			branch.push({ type: "custom", customType, data });
		},
		sendMessage: (message: unknown, sendOptions: unknown) => sent.push({ message, options: sendOptions }),
		sendUserMessage: async (text: string, sendOptions: any) => {
			userMessages.push({ text, options: sendOptions });
			if (settling) deferred.push(text);
			else await runCommand(text);
		},
		getCommands: () => (goalX === "absent" ? [] : [{ name: "goal-settings" }]),
		getAllTools: () => [{ name: "mcp__docs__search", annotations: { readOnlyHint: true } }],
		getThinkingLevel: () => options.thinkingLevel,
		setModel: async (model: any) => {
			if (options.setModelGate) await options.setModelGate();
			modelChanges.push(model);
			if (model.throwError) throw new Error(model.throwError);
			return model.auth !== false;
		},
		setThinkingLevel: (level: string) => {
			thinkingChanges.push(level);
		},
		events,
	};
	goalPlan(pi as never, { agentDir });
	const command = (name: string, args = "") => commands.get(name)!(args, ctx);
	const event = (name: string, payload: unknown = {}) => handlers.get(name)?.(payload, ctx);
	const propose = (params: Record<string, unknown>, signal?: AbortSignal) => tools.get(PROPOSE_TOOL)!.execute("call", params, signal, undefined, ctx);
	const section = async () => {
		const sections: Record<string, string | null> = {};
		await event("before_agent_start", { systemPromptOptions: { sections } });
		return sections;
	};
	/** Deliver agent_settled to this extension, then to the extensions after it (slowly), then run what Pi deferred. */
	const settle = async (laterHandlersMs = 0) => {
		settling = true;
		const rpcBefore = rpc.length;
		await event("agent_settled", { aborted: false });
		await new Promise((resolve) => setTimeout(resolve, laterHandlersMs));
		const rpcDuringSettle = rpc.length - rpcBefore;
		settling = false;
		for (const text of deferred.splice(0)) await runCommand(text);
		return rpcDuringSettle;
	};
	const latestState = () => branch.filter((entry) => entry.customType === STATE_ENTRY).at(-1)?.data as any;
	const plan = () => path.join(".pi", "plans", latestState().slug);
	return {
		cwd, branch, replacements, resumed, sent, notices, statuses, confirms, rpc, userMessages, tools, handlers, commands,
		modelChanges, thinkingChanges,
		command, event, propose, section, settle, latestState, plan,
		allowNewSession: () => { options.cancelNewSession = false; },
		setIdle: (value: boolean) => { idle = value; },
		setGoalX: (mode: GoalXMode) => { goalX = mode; },
		setFocusedObjective: (objective: string | undefined) => { focusedObjective = objective; },
		/** With goalX "silent": answer snapshots, stay silent on everything else. */
		answerSnapshotsOnly: (value: boolean) => { snapshotsOnly = value; },
		onSnapshot: (hook: (() => void) | undefined) => { beforeSnapshotReply = hook; },
		holdConfirmation: () => {
			let release!: () => void;
			confirmGate = new Promise((resolve) => { release = resolve; });
			return () => { confirmGate = undefined; release(); };
		},
		holdSettings: () => {
			let release!: () => void;
			settingsGate = new Promise((resolve) => { release = resolve; });
			return () => { settingsGate = undefined; release(); };
		},
		aborts: () => aborts,
		setSettings: (next: { objectiveMaxChars?: number; disableContracts?: boolean }) => Object.assign(options, next),
		setFailAfterCreate: (value: boolean) => { options.failAfterCreate = value; },
	};
}

const contract = {
	objective: "Add CSV export",
	successCriteria: ["Download works"],
	constraints: ["No new dependencies"],
	outOfScope: ["PDF"],
	blockerRule: "Stop and ask",
};

async function readyToPropose(h: ReturnType<typeof harness>) {
	await h.command("plan", "x");
	await h.section();
	writeFinishedPlan(h.cwd, h.latestState().slug);
}

test("registers the plan commands, the model-only proposal tool and its hooks", () => {
	const h = harness();
	assert.deepEqual([...h.commands.keys()].sort(), ["plan", "plan-cancel", START_GOAL_COMMAND]);
	assert.deepEqual([...h.tools.keys()], [PROPOSE_TOOL]);
	assert.equal(h.tools.get(PROPOSE_TOOL).exposure, "model-only");
	assert.equal(h.tools.get(PROPOSE_TOOL).executionMode, "sequential", "calls after it in the batch wait for the user's answer");
	assert.deepEqual([...h.handlers.keys()].sort(), ["agent_settled", "before_agent_start", "session_shutdown", "session_start", "session_tree", "tool_call", "turn_end"]);
});

test("/plan starts a draft: skeleton, persisted state, status, prompt section and a kickoff turn", async () => {
	const h = harness();
	await h.event("session_start");
	await h.command("plan", "Add CSV export");
	const root = path.join(h.cwd, h.plan());
	assert.deepEqual(fs.readdirSync(root), ["design.md"]);
	assert.match(h.statuses.at(-1)!, /^plan: \d{8}-\d{6}-add-csv-export$/);
	assert.match(h.sent[0].message.content, /Start a new plan/);
	assert.deepEqual(h.sent[0].options, { triggerTurn: true });
	assert.match((await h.section())["goal-plan"]!, /\[PLAN DRAFTING ACTIVE\]/);

	await h.command("plan", "also support filters");
	assert.match(h.sent[1].message.content, /Continue the current plan/);
	assert.equal(path.join(h.cwd, h.plan()), root, "the same plan continues");
});

test("/plan validates its input, refuses while the agent runs, and warns without pi-goal-x", async () => {
	const h = harness({ goalX: "absent" });
	await h.command("plan");
	assert.match(h.notices.at(-1)![0], /Provide a topic/);
	h.setIdle(false);
	await h.command("plan", "x");
	assert.match(h.notices.at(-1)![0], /Wait for the current run/);
	assert.equal(h.sent.length, 0);
	h.setIdle(true);
	await h.command("plan", "x");
	assert.match(h.notices.at(-1)![0], /pi-goal-x is not loaded/);
});

test("the guard applies while drafting, and blocks codemode and unknown tools", async () => {
	const h = harness();
	assert.equal(await h.event("tool_call", { toolName: "write", input: { path: "src/a.ts" } }), undefined);
	await h.command("plan", "x");
	assert.equal((await h.event("tool_call", { toolName: "write", input: { path: "src/a.ts" } }))?.block, true);
	assert.equal(await h.event("tool_call", { toolName: "write", input: { path: path.join(h.plan(), "design.md") } }), undefined);
	assert.equal((await h.event("tool_call", { toolName: "codemode", input: {} }))?.block, true);
	assert.equal((await h.event("tool_call", { toolName: "manage_extensions", input: { action: "disable" } }))?.block, true);
});

test("a proposal needs a draft, a complete contract, a finished plan and pi-goal-x", async () => {
	const h = harness();
	assert.equal((await h.propose(contract)).isError, true, "no draft");
	await h.command("plan", "x");
	assert.match((await h.propose({ ...contract, constraints: [] })).content[0].text, /constraints/);
	assert.match((await h.propose(contract)).content[0].text, /no content under/);
	writeFinishedPlan(h.cwd, h.latestState().slug);
	h.setGoalX("absent");
	assert.match((await h.propose(contract)).content[0].text, /pi-goal-x is not loaded/);
	assert.equal(h.confirms.length, 0);
});

test("a proposal over pi-goal-x's objectiveMaxChars is rejected before asking", async () => {
	const h = harness({ objectiveMaxChars: 100 });
	await readyToPropose(h);
	assert.match((await h.propose(contract)).content[0].text, /objectiveMaxChars is 100/);
	assert.equal(h.confirms.length, 0);
});

test("a proposal waits for pi-goal-x's settings: no answer is not 'no limit'", async () => {
	const h = harness({ objectiveMaxChars: -1 });
	await readyToPropose(h);
	const { promise, resolve } = Promise.withResolvers<unknown>();
	const timers = await import("node:timers/promises");
	void h.propose(contract).then(resolve);
	await timers.setTimeout(2_100);
	assert.match(((await promise) as any).content[0].text, /could not read pi-goal-x's settings/);
	assert.equal(h.confirms.length, 0);
});

test("with completion contracts disabled in pi-goal-x, the confirmation says the command will not run", async () => {
	const h = harness({ disableContracts: true });
	await readyToPropose(h);
	await h.propose({ ...contract, verificationContract: "Verify command: `npm test`" });
	assert.match(h.confirms[0].title, /disableContracts\): the verification contract is left out and this command will not run:\n {2}npm test$/);
	assert.ok(!h.confirms[0].title.includes("Verification contract:"), "the objective carries no contract");
});

test("a hand-off under changed pi-goal-x settings goes back to drafting instead of creating the goal", async () => {
	const h = harness({ disableContracts: true, goalX: "refuse" });
	await readyToPropose(h);
	await h.propose({ ...contract, verificationContract: "Verify command: `npm test`" });
	assert.deepEqual(h.latestState().confirmedWith, { contractsDisabled: true });
	await h.settle();
	assert.equal(h.latestState().phase, "confirmed");

	const refusedAttempts = h.rpc.filter((request) => request.method === "action").length;
	h.setGoalX("answer");
	h.setSettings({ disableContracts: false });
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, refusedAttempts, "nothing more is sent");
	assert.match(h.notices.at(-1)![0], /disableContracts changed.*back in drafting/);
	assert.equal(h.latestState().phase, "drafting");

	const limited = harness({ goalX: "refuse" });
	await readyToPropose(limited);
	await limited.propose(contract);
	await limited.settle();
	const limitedAttempts = limited.rpc.filter((request) => request.method === "action").length;
	limited.setGoalX("answer");
	limited.setSettings({ objectiveMaxChars: 50 });
	await limited.command(START_GOAL_COMMAND);
	assert.equal(limited.rpc.filter((request) => request.method === "action").length, limitedAttempts);
	assert.match(limited.notices.at(-1)![0], /over pi-goal-x's objectiveMaxChars of 50/);
});

test("the confirmation shows a command pi-goal-x will run, and gets the run's abort signal", async () => {
	const h = harness();
	await readyToPropose(h);
	const controller = new AbortController();
	await h.propose({ ...contract, verificationContract: "Verify command: `npm test`" }, controller.signal);
	assert.match(h.confirms[0].title, /will run this command itself before the completion audit:\n {2}npm test$/);
	assert.equal(h.confirms[0].opts.signal, controller.signal);
});

test("a confirmed proposal hands off after settling, even when later settle handlers are slow", async () => {
	const h = harness();
	await readyToPropose(h);
	const result = await h.propose(contract);
	assert.equal(result.terminate, true);
	assert.match(h.confirms[0].title, /\n\n=== Goal ===\nObjective: Add CSV export\nExecution blueprint: /);
	assert.deepEqual(h.confirms[0].choices, ["Yes, implement in this session", "Yes, clear context and implement", "Keep drafting"]);
	assert.deepEqual(h.latestState(), { phase: "confirmed", slug: h.latestState().slug, topic: "x", objective: result.details.objective, confirmedWith: { contractsDisabled: false } });
	assert.equal((await h.section())["goal-plan"], null, "the drafting section is removed once");

	const rpcDuringSettle = await h.settle(80);
	assert.equal(rpcDuringSettle, 0, "nothing reaches pi-goal-x while agent_settled is still being delivered");
	assert.deepEqual(h.userMessages, [{ text: `/${START_GOAL_COMMAND}`, options: { expandPromptTemplates: true } }]);
	assert.deepEqual(h.rpc.map((request) => request.method), ["settings", "snapshot", "settings", "action"]);
	assert.deepEqual(h.rpc[3].params, { name: "command", id: "goal-direct", args: result.details.objective });
	assert.equal(h.rpc[3].sessionId, "s1");
	assert.deepEqual(h.notices.at(-1), ["Goal created from the plan: CSV export.", "info"]);
	assert.deepEqual(h.latestState(), { phase: "idle" });

	await h.settle();
	assert.equal(h.rpc.length, 4, "the goal is created only once");
});

test("clearing context carries only the approved plan to a fresh session and starts the goal there", async () => {
	const h = harness({ choice: "clear" });
	h.branch.push({ type: "message", message: { role: "user", content: "Earlier exploration" } });
	await readyToPropose(h);
	const design = path.join(h.plan(), "design.md");
	const result = await h.propose(contract);
	assert.equal(h.latestState().clearContext, true);
	assert.equal(h.replacements.length, 0);

	assert.equal(await h.settle(), 0);
	const [replacement] = h.replacements;
	assert.equal(replacement.parent, path.join(h.cwd, "s1.jsonl"));
	const messages = replacement.branch.filter((entry) => entry.type === "message");
	assert.equal(messages.length, 1);
	assert.partialDeepStrictEqual(messages[0].message, { role: "user", content: `Implement the approved plan in ${design}.` });
	assert.deepEqual(h.rpc.map((request) => [request.method, request.sessionId]), [
		["settings", "s1"], ["snapshot", "s2"], ["settings", "s2"], ["action", "s2"],
	]);
	assert.equal(h.rpc.at(-1).params.args, result.details.objective);
	assert.equal(h.latestState().handoffSession, replacement.file);
	assert.equal(h.branch[0].type, "message", "the draft history remains in the parent session");
	await h.event("session_start", { reason: "resume" });
	assert.deepEqual(h.latestState(), { phase: "idle" });
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1);
});

test("a cancelled fresh session is retried in a fresh session after reload", async () => {
	const h = harness({ choice: "clear", cancelNewSession: true });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.match(h.notices.at(-1)![0], /Session switch cancelled/);
	assert.equal(h.latestState().clearContext, true);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0);

	await h.event("session_shutdown", { reason: "reload" });
	await h.event("session_start", { reason: "reload" });
	h.allowNewSession();
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.replacements.length, 1);
	assert.equal(h.rpc.at(-1).sessionId, "s2");
	assert.equal(h.rpc.at(-1).method, "action");
});

test("a refused goal stays confirmed in the replacement session and retries there", async () => {
	const h = harness({ choice: "clear", goalX: "refuse" });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.match(h.notices.at(-1)![0], /Could not create the goal: refused/);
	assert.equal(h.latestState().handoffSession, h.replacements[0].file);

	const replacement = harness({ cwd: h.cwd, sessionId: "s2" });
	replacement.branch.push(...h.replacements[0].branch);
	await replacement.event("session_start", { reason: "reload" });
	assert.equal(replacement.latestState().phase, "confirmed");
	assert.equal(replacement.latestState().clearContext, undefined);
	await replacement.command(START_GOAL_COMMAND);
	assert.equal(replacement.replacements.length, 0);
	assert.equal(replacement.rpc.at(-1).sessionId, "s2");
	assert.equal(replacement.rpc.at(-1).method, "action");
	assert.deepEqual(replacement.latestState(), { phase: "idle" });
});

test("retry after an incomplete replacement write creates one goal in a new session", async () => {
	const h = harness({ choice: "clear", failFreshSession: "before-persistence" });
	await readyToPropose(h);
	await h.propose(contract);
	await assert.rejects(h.settle(), /replacement write failed/);
	const incomplete = h.latestState().handoffSession;
	assert.ok(incomplete);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0);

	await h.event("session_start", { reason: "resume" });
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.resumed.length, 0);
	assert.equal(h.replacements.length, 1);
	assert.notEqual(h.replacements[0].file, incomplete);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1);
});

test("retry after persisting a replacement resumes that session and creates one goal", async () => {
	const h = harness({ choice: "clear", failFreshSession: "after-persistence" });
	await readyToPropose(h);
	await h.propose(contract);
	await assert.rejects(h.settle(), /replacement bind failed/);
	const saved = h.latestState().handoffSession;
	assert.ok(saved);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0);

	await h.event("session_start", { reason: "resume" });
	await h.command(START_GOAL_COMMAND);
	assert.deepEqual(h.resumed, [saved]);
	assert.equal(h.replacements.length, 0);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1);
	await h.event("session_start", { reason: "resume" });
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("an ephemeral session offers approval in place and keeps the existing conversation", async () => {
	const h = harness({ ephemeral: true });
	await readyToPropose(h);
	await h.propose(contract);
	assert.deepEqual(h.confirms[0].choices, ["Yes, implement in this session", "Keep drafting"]);
	await h.settle();
	assert.equal(h.replacements.length, 0);
	assert.equal(h.rpc.at(-1).method, "action");
	assert.equal(h.rpc.at(-1).sessionId, "s1");
});

test("after confirmation every further tool call of that run is blocked and asks to terminate", async () => {
	const h = harness();
	await readyToPropose(h);
	await h.propose(contract);
	for (const call of [{ toolName: "read", input: { path: "x" } }, { toolName: "write", input: { path: path.join(h.plan(), "design.md") } }]) {
		const blocked = await h.event("tool_call", call);
		assert.equal(blocked?.block, true, call.toolName);
		assert.equal(blocked?.terminate, true);
	}
	await h.settle();
	assert.equal(await h.event("tool_call", { toolName: "write", input: { path: "src/a.ts" } }), undefined, "the next run is ordinary work");
});

test("a confirmed batch that would continue is aborted at its turn end; a single proposal is not", async () => {
	const h = harness();
	await readyToPropose(h);
	await h.propose(contract);
	await h.event("turn_end", { toolResults: [{ toolName: PROPOSE_TOOL }] });
	assert.equal(h.aborts(), 0, "a lone proposal terminates by itself");
	await h.event("turn_end", { toolResults: [{ toolName: "read" }, { toolName: PROPOSE_TOOL }] });
	assert.equal(h.aborts(), 1, "a mixed batch would ask the model again");
	await h.settle();
	assert.deepEqual(h.latestState(), { phase: "idle" }, "the hand-off still happens after the abort");
	await h.event("turn_end", { toolResults: [{ toolName: "read" }, { toolName: "grep" }] });
	assert.equal(h.aborts(), 1, "ordinary turns are left alone");
});

test("only one proposal can wait for confirmation at a time", async () => {
	const h = harness();
	await readyToPropose(h);
	const release = h.holdConfirmation();
	const first = h.propose(contract);
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	const second = await h.propose(contract);
	assert.match(second.content[0].text, /already waiting for the user/);
	release();
	assert.equal((await first).terminate, true);
	assert.equal(h.confirms.length, 1);
});

test("declining or cancelling keeps drafting", async () => {
	const declined = harness({ choice: "draft" });
	await readyToPropose(declined);
	const result = await declined.propose(contract);
	assert.equal(result.terminate, undefined);
	assert.match(result.content[0].text, /did not confirm/);
	await declined.settle();
	assert.equal(declined.rpc.filter((request) => request.method === "action").length, 0);
	assert.equal(declined.latestState().phase, "drafting");

	const cancelled = harness();
	await readyToPropose(cancelled);
	const controller = new AbortController();
	controller.abort();
	assert.match((await cancelled.propose(contract, controller.signal)).content[0].text, /cancelled/);
	assert.equal(cancelled.latestState().phase, "drafting");
});

test("a refused hand-off keeps the plan confirmed for /plan-start-goal", async () => {
	const h = harness({ goalX: "refuse" });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.match(h.notices.at(-1)![0], /Could not create the goal: refused.*Fix the cause/);
	assert.equal(h.latestState().phase, "confirmed");
	assert.match(h.statuses.at(-1)!, /plan-start-goal/);

	h.setGoalX("answer");
	await h.command(START_GOAL_COMMAND);
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("a timed-out existence check sends nothing and can simply be retried", async (t) => {
	const h = harness({ goalX: "silent" });
	await readyToPropose(h);
	const { details } = await h.propose(contract);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const pending = h.settle();
	for (let step = 0; step < 4; step++) {
		await new Promise((resolve) => setImmediate(resolve));
		t.mock.timers.tick(10_000);
	}
	await pending;
	t.mock.timers.reset();
	assert.deepEqual(h.rpc.map((request) => request.method), ["settings", "snapshot"], "no goal-direct was sent");
	assert.match(h.notices.at(-1)![0], /did not answer whether/);
	assert.equal(h.latestState().sent, undefined);

	h.setGoalX("answer");
	await h.command(START_GOAL_COMMAND);
	assert.deepEqual(h.rpc.map((request) => request.method), ["settings", "snapshot", "snapshot", "settings", "action"]);
	assert.deepEqual(h.rpc.at(-1).params.args, details.objective);
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("an unanswered goal-direct is never resent by itself, even when the goal is not focused", async (t) => {
	const h = harness({ goalX: "silent" });
	await readyToPropose(h);
	await h.propose(contract);
	h.answerSnapshotsOnly(true);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const pending = h.settle();
	for (let step = 0; step < 4; step++) {
		await new Promise((resolve) => setImmediate(resolve));
		t.mock.timers.tick(10_000);
	}
	await pending;
	t.mock.timers.reset();
	assert.deepEqual(h.rpc.map((request) => request.method), ["settings", "snapshot", "settings", "action"]);
	assert.match(h.notices.at(-1)![0], /may still have been created.*force/);
	assert.equal(h.latestState().sent, true, "the unanswered request is recorded");

	// The goal was created after all but is not focused (/goal-unfocus): a plain retry must not resend.
	h.setGoalX("answer");
	await h.event("session_start");
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1, "no second goal-direct");
	assert.match(h.notices.at(-1)![0], /may already exist without being focused.*force/);

	await h.command(START_GOAL_COMMAND, "force");
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 2, "force resends");
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("a run that starts while the existence check is pending defers the goal to its settle", async () => {
	const h = harness();
	await readyToPropose(h);
	await h.propose(contract);
	h.onSnapshot(() => h.setIdle(false));
	await h.settle();
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0, "no goal-direct while another run is in progress");
	assert.match(h.notices.at(-1)![0], /created once the current run settles/);
	assert.equal(h.latestState().phase, "confirmed");

	h.onSnapshot(undefined);
	h.setIdle(true);
	await h.settle();
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1, "the run that took over hands off when it settles");
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("a failure after goal-direct ran keeps the sent mark: a plain retry does not create a second goal", async () => {
	const h = harness({ failAfterCreate: true });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.match(h.notices.at(-1)![0], /no definite answer to the request for the goal \(snapshot crashed\)/);
	assert.equal(h.latestState().sent, true);
	h.setFailAfterCreate(false);
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1, "the goal is not focused, and still nothing is resent");
});

test("an explicit force survives a hand-off deferred to the next settle", async () => {
	const h = harness({ failAfterCreate: true });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	h.setFailAfterCreate(false);
	h.onSnapshot(() => h.setIdle(false));
	await h.command(START_GOAL_COMMAND, "force");
	assert.match(h.notices.at(-1)![0], /created once the current run settles/);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1);

	h.onSnapshot(undefined);
	h.setIdle(true);
	await h.settle();
	assert.deepEqual(h.userMessages.at(-1), { text: `/${START_GOAL_COMMAND} force`, options: { expandPromptTemplates: true } });
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 2, "sent exactly once more");
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("a forced retry that certainly did not run keeps the earlier unknown result", async () => {
	const h = harness({ failAfterCreate: true });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.equal(h.latestState().sent, true, "first request: result unknown");

	h.setFailAfterCreate(false);
	h.setGoalX("refuse");
	await h.command(START_GOAL_COMMAND, "force");
	assert.equal(h.latestState().sent, true, "the refusal proves nothing about the first request");
	assert.match(h.notices.at(-1)![0], /earlier request still has no definite answer/);

	h.setGoalX("answer");
	const sentBefore = h.rpc.filter((request) => request.method === "action").length;
	await h.command(START_GOAL_COMMAND);
	assert.equal(h.rpc.filter((request) => request.method === "action").length, sentBefore, "a plain retry still does not resend");
});

test("a refused goal-direct clears the sent mark so a plain retry resends", async () => {
	const h = harness({ goalX: "refuse" });
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.equal(h.latestState().sent, undefined, "never sent with an unknown result");
	h.setGoalX("answer");
	await h.command(START_GOAL_COMMAND);
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("an already created goal for the plan is recognized even with the old blueprint wording", async () => {
	const h = harness();
	await readyToPropose(h);
	const { details } = await h.propose(contract);
	const oldObjective = details.objective.replace(/\(Design, Story Breakdown\).*/, "(Design, Story Breakdown, Task Plan) and the task cards in tasks/.");
	const preset = harness({ focusedObjective: oldObjective });
	preset.branch.push(...h.branch);
	await preset.event("session_start");
	await preset.command(START_GOAL_COMMAND);
	assert.deepEqual(preset.rpc.map((request) => request.method), ["snapshot"], "only the existence check");
	assert.match(preset.notices.at(-1)![0], /already exists/);
	assert.deepEqual(preset.latestState(), { phase: "idle" });
});

test("a confirmed plan survives a reload and is announced, without handing off by itself", async () => {
	const h = harness();
	await readyToPropose(h);
	await h.propose(contract);
	await h.event("session_shutdown");
	await h.event("session_start");
	assert.match(h.notices.at(-1)![0], /Run \/plan-start-goal/);
	await h.settle();
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0, "the confirming run is gone");

	await h.command("plan", "y");
	assert.match(h.notices.at(-1)![0], /waiting to finish its handoff/, "a new plan waits for the confirmed one");
	await h.command(START_GOAL_COMMAND);
	assert.deepEqual(h.latestState(), { phase: "idle" });
});

test("a reply that arrives after the session changed is ignored", async (t) => {
	const h = harness({ goalX: "silent" });
	await readyToPropose(h);
	await h.propose(contract);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const pending = h.settle();
	await new Promise((resolve) => setImmediate(resolve));
	await h.event("session_shutdown");
	const noticesBefore = h.notices.length;
	for (let step = 0; step < 4; step++) {
		await new Promise((resolve) => setImmediate(resolve));
		t.mock.timers.tick(10_000);
	}
	await pending;
	t.mock.timers.reset();
	assert.deepEqual(h.notices.slice(noticesBefore), [], "the old session's callback touches nothing");
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 0);
});

test("/plan-cancel ends drafting or drops a confirmed plan, keeping the files", async () => {
	const h = harness();
	await h.command("plan-cancel");
	assert.match(h.notices.at(-1)![0], /No plan is being drafted/);
	await h.command("plan", "x");
	const root = path.join(h.cwd, h.plan());
	await h.event("session_start");
	assert.ok((await h.section())["goal-plan"], "a restored draft keeps its section");
	await h.command("plan-cancel");
	assert.ok(fs.existsSync(path.join(root, "design.md")));
	assert.equal(h.statuses.at(-1), undefined);
	await h.event("session_tree");
	assert.equal((await h.section())["goal-plan"], null, "after a restore the section is cleared once");
	assert.equal(await h.event("tool_call", { toolName: "write", input: { path: "src/a.ts" } }), undefined);
});

test("new-session preset offers preset and current choices and applies model + thinking level in the fresh session", async () => {
	const availableModels = [
		{ provider: "magpie", id: "desktop/group/glm-flash" },
		{ provider: "openai", id: "gpt-5" },
	];
	const h = harness({
		choice: "clear",
		model: { provider: "openai", id: "gpt-5" },
		thinkingLevel: "medium",
		availableModels,
	});
	fs.writeFileSync(
		path.join(h.cwd, "extensions-settings.json"),
		JSON.stringify({
			"goal-plan": {
				mode: "preset",
				model: {
					provider: "magpie",
					id: "desktop/group/glm-flash",
					thinking: "high",
				},
			},
		}),
	);
	await readyToPropose(h);
	const proposal = await h.propose(contract);
	assert.equal(proposal.isError, undefined);
	assert.deepEqual(h.confirms[0].choices, [
		"Yes, implement in this session",
		"Yes, clear context and implement (magpie/desktop/group/glm-flash, thinking: high)",
		"Yes, clear context and implement (follow current session)",
		"Keep drafting",
	]);
	await h.settle();
	assert.equal(h.replacements.length, 1);
	assert.deepEqual(h.replacements[0].modelChanges, [{ provider: "magpie", id: "desktop/group/glm-flash" }]);
	assert.deepEqual(h.replacements[0].thinkingChanges, ["high"]);
});

test("choosing follow-current-session carries the drafting session model and thinking level into the fresh session", async () => {
	const availableModels = [
		{ provider: "magpie", id: "desktop/group/glm-flash" },
		{ provider: "openai", id: "gpt-5" },
	];
	const h = harness({
		choice: "clear-current",
		model: { provider: "openai", id: "gpt-5" },
		thinkingLevel: "low",
		availableModels,
	});
	fs.writeFileSync(
		path.join(h.cwd, "extensions-settings.json"),
		JSON.stringify({
			"goal-plan": {
				mode: "current",
				model: {
					provider: "magpie",
					id: "desktop/group/glm-flash",
					thinking: "high",
				},
			},
		}),
	);
	await readyToPropose(h);
	await h.propose(contract);
	// With mode: "current", follow-current-session is listed ahead of the preset
	assert.deepEqual(h.confirms[0].choices, [
		"Yes, implement in this session",
		"Yes, clear context and implement (follow current session)",
		"Yes, clear context and implement (magpie/desktop/group/glm-flash, thinking: high)",
		"Keep drafting",
	]);
	await h.settle();
	assert.equal(h.replacements.length, 1);
	assert.deepEqual(h.replacements[0].modelChanges, [{ provider: "openai", id: "gpt-5" }]);
	assert.deepEqual(h.replacements[0].thinkingChanges, ["low"]);
});

test("unavailable preset model warns without blocking goal creation", async () => {
	const h = harness({
		choice: "clear",
		availableModels: [],
	});
	fs.writeFileSync(
		path.join(h.cwd, "extensions-settings.json"),
		JSON.stringify({
			"goal-plan": {
				model: {
					provider: "magpie",
					id: "missing-model",
					thinking: "xhigh",
				},
			},
		}),
	);
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.equal(h.replacements.length, 1);
	assert.deepEqual(h.replacements[0].thinkingChanges, ["xhigh"]);
	assert.ok(h.notices.some(([msg, level]) => level === "warning" && msg.includes("magpie/missing-model")));
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1, "goal is still created");
});

test("setModel auth failure or throw warns without aborting thinkingLevel or goal creation", async () => {
	const h = harness({
		choice: "clear",
		availableModels: [{ provider: "magpie", id: "broken-oauth", throwError: "OAuth refresh failed" }],
	});
	fs.writeFileSync(
		path.join(h.cwd, "extensions-settings.json"),
		JSON.stringify({
			"goal-plan": {
				model: {
					provider: "magpie",
					id: "broken-oauth",
					thinking: "high",
				},
			},
		}),
	);
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.equal(h.replacements.length, 1);
	assert.deepEqual(h.replacements[0].thinkingChanges, ["high"]);
	assert.ok(h.notices.some(([msg, level]) => level === "warning" && msg.includes("OAuth refresh failed")));
	assert.equal(h.rpc.filter((request) => request.method === "action").length, 1, "goal is still created");
});

test("choosing implement-in-this-session ignores new-session preset and skips model changes", async () => {
	const h = harness({
		model: { provider: "openai", id: "gpt-5" },
		thinkingLevel: "low",
		availableModels: [{ provider: "magpie", id: "glm-flash" }],
	});
	fs.writeFileSync(
		path.join(h.cwd, "extensions-settings.json"),
		JSON.stringify({
			"goal-plan": {
				model: {
					provider: "magpie",
					id: "glm-flash",
					thinking: "high",
				},
			},
		}),
	);
	await readyToPropose(h);
	await h.propose(contract);
	await h.settle();
	assert.equal(h.replacements.length, 0);
	assert.deepEqual(h.modelChanges, []);
	assert.deepEqual(h.thinkingChanges, []);
});

test("session_shutdown during pending setModel stops thinkingLevel and warning writes", async () => {
	let releaseSetModel!: () => void;
	const gate = new Promise<void>((resolve) => { releaseSetModel = resolve; });
	const storage = SessionManager.create(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "goal-plan-race-"))), undefined);
	temp.push(path.dirname(storage.getSessionFile()!));
	storage.appendCustomEntry(STATE_ENTRY, {
		phase: "confirmed",
		slug: "20260401-120000-race",
		topic: "race",
		objective: "=== Goal ===\nObjective: test",
		newSessionOverride: { provider: "magpie", model: "slow-model", thinkingLevel: "high" },
	});
	const h = harness({
		cwd: path.dirname(storage.getSessionFile()!),
		storage,
		availableModels: [{ provider: "magpie", id: "slow-model", auth: false }],
		setModelGate: () => gate,
	});
	await h.event("session_start", { reason: "resume" });
	const noticesBefore = h.notices.length;
	const pending = h.command(START_GOAL_COMMAND);
	await new Promise((resolve) => setImmediate(resolve));
	await h.event("session_shutdown", { reason: "new" });
	releaseSetModel();
	await pending;
	assert.deepEqual(h.thinkingChanges, [], "must not set thinking level after session shutdown");
	assert.deepEqual(h.notices.slice(noticesBefore), [], "must not emit warning after session shutdown");
});

test("concurrent propose_plan_goal while settings RPC is pending is rejected immediately", async () => {
	const h = harness();
	await readyToPropose(h);
	const release = h.holdSettings();
	const first = h.propose(contract);
	const second = await h.propose(contract);
	assert.equal(second.isError, true);
	assert.match(second.content[0].text, /already waiting for the user/);
	release();
	const firstResult = await first;
	assert.equal(firstResult.terminate, true);
});

test("session_shutdown while settings RPC is pending prevents confirmation dialog from opening", async () => {
	const h = harness();
	await readyToPropose(h);
	const release = h.holdSettings();
	const pending = h.propose(contract);
	await new Promise((resolve) => setImmediate(resolve));
	await h.event("session_shutdown", { reason: "new" });
	release();
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /plan changed while waiting/);
	assert.equal(h.confirms.length, 0);
	assert.equal(h.latestState().phase, "drafting");
});

test("switching to another drafting session while confirmation is open does not confirm the new plan", async () => {
	const h = harness();
	await readyToPropose(h);
	const release = h.holdConfirmation();
	const pending = h.propose(contract);
	await new Promise((resolve) => setImmediate(resolve));
	// Switch to a branch that is also in drafting phase with a different slug.
	h.branch.push({ type: "custom", customType: STATE_ENTRY, data: { phase: "drafting", slug: "20260402-000000-other", topic: "other" } });
	await h.event("session_tree");
	release();
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /plan changed while waiting/);
	assert.deepEqual(h.latestState(), { phase: "drafting", slug: "20260402-000000-other", topic: "other" });
});

test("aborting during pending settings RPC skips settings warnings and confirmation dialog", async () => {
	const h = harness();
	fs.writeFileSync(path.join(h.cwd, "extensions-settings.json"), "{not-json");
	await readyToPropose(h);
	const release = h.holdSettings();
	const controller = new AbortController();
	const noticesBefore = h.notices.length;
	const pending = h.propose(contract, controller.signal);
	await new Promise((resolve) => setImmediate(resolve));
	controller.abort();
	release();
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /run was cancelled/);
	assert.equal(h.confirms.length, 0);
	assert.deepEqual(h.notices.slice(noticesBefore), []);
});

test("a new drafting session can propose while an old session's confirmation is still pending", async () => {
	const h = harness();
	await readyToPropose(h);
	const releaseOld = h.holdConfirmation();
	const oldProposal = h.propose(contract);
	await new Promise((resolve) => setImmediate(resolve));

	// Switch to a new drafting branch before old confirmation resolves.
	h.branch.push({ type: "custom", customType: STATE_ENTRY, data: { phase: "drafting", slug: "20260402-000001-fresh", topic: "fresh" } });
	fs.mkdirSync(path.join(h.cwd, ".pi", "plans", "20260402-000001-fresh"), { recursive: true });
	writeFinishedPlan(h.cwd, "20260402-000001-fresh");
	await h.event("session_tree");

	// Clear confirm gate for the new proposal and propose immediately.
	const releaseNew = h.holdConfirmation();
	const newProposal = h.propose(contract);
	await new Promise((resolve) => setImmediate(resolve));
	releaseNew();
	const newResult = await newProposal;
	assert.equal(newResult.terminate, true);

	releaseOld();
	const oldResult = await oldProposal;
	assert.equal(oldResult.isError, true);
	assert.match(oldResult.content[0].text, /plan changed while waiting/);
	assert.equal(h.latestState().phase, "confirmed");
	assert.equal(h.latestState().slug, "20260402-000001-fresh");
});
