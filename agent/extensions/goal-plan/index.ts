/**
 * Plan mode for pi-goal-x: draft a design in 3 stages, then hand the
 * confirmed plan to pi-goal-x in this session or a fresh one.
 *
 *   /plan <topic>      start a plan, or feed new input to the current one
 *   /plan-cancel       stop drafting; the plan files stay on disk
 *   /plan-start-goal   create the goal of a confirmed plan (runs by itself
 *                      after confirmation; run it by hand after a reload or a
 *                      failed hand-off; `force` resends after an unanswered
 *                      request)
 *
 * While drafting, the drafting section rides the system prompt and the
 * drafting guard limits tool calls. The model finishes with
 * propose_plan_goal, a sequential tool, so the calls after it in the same
 * batch run after the user answers. Once the user confirms, the state
 * becomes `confirmed` (persisted), every further tool call of that run is
 * blocked, and a batch that would still continue is stopped at its turn end.
 * After the run settles, /plan-start-goal is queued through Pi's own deferred
 * command dispatch: it runs only after every agent_settled handler (pi-goal-x's
 * included) has returned, so pi-goal-x starts the new goal. It creates the
 * goal only while the session is idle, through pi-goal-x's host RPC (the same
 * handler as `/goal-direct`).
 *
 * This module is the Pi adapter; plan.ts, prompts.ts and guard.ts hold the
 * logic, ../goal-x-rpc/rpc.ts the pi-goal-x client.
 */

import fs from "node:fs";
import path from "node:path";

import { Type } from "typebox";
import { type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext, getAgentDir, parseSessionEntries, SessionManager } from "@earendil-works/pi-coding-agent";

import { createGoal, type EventBus, focusedGoalObjective, goalCreationSettings, isGoalXLoaded } from "../goal-x-rpc/rpc.ts";
import { confirmGoalProposal } from "./confirm-overlay.ts";
import { gateDraftingToolCall } from "./guard.ts";
import {
	blueprintReference,
	buildGoalObjective,
	createPlan,
	type ConfirmedPlan,
	type ConfirmedSettings,
	type DraftState,
	type GoalProposal,
	planPaths,
	planProblem,
	proposalProblem,
	realPlanRoot,
	restoreDraftState,
	STATE_ENTRY,
	verifyCommand,
} from "./plan.ts";
import { draftingSection, draftingStartMessage } from "./prompts.ts";
import {
	formatSessionOverride,
	type GoalPlanSettings,
	isThinkingLevel,
	parseGoalPlanSettings,
	resolveNewSessionOverride,
	type SessionModelOverride,
	SETTINGS_FILE,
} from "./settings.ts";

export const PROPOSE_TOOL = "propose_plan_goal";
export const START_GOAL_COMMAND = "plan-start-goal";
const SECTION_NAME = "goal-plan";
const STATUS_KEY = "goal-plan";
const MESSAGE_TYPE = "goal-plan";
const KEEP_CONTEXT = "Yes, implement in this session";
const CLEAR_CONTEXT = "Yes, clear context and implement";
const KEEP_DRAFTING = "Keep drafting";

export interface GoalPlanOptions {
	/** Override the directory holding `goal-plan-settings.json` (defaults to Pi's agent dir). */
	agentDir?: string;
}

function loadGoalPlanSettings(agentDir: string): GoalPlanSettings {
	const file = path.join(agentDir, SETTINGS_FILE);
	let raw: string | undefined;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseGoalPlanSettings(undefined);
		return {
			newSessionMode: "preset",
			warnings: [`Could not read ${SETTINGS_FILE}: ${error instanceof Error ? error.message : String(error)}`],
		};
	}
	return parseGoalPlanSettings(raw);
}

function currentSessionOverride(ctx: ExtensionContext, pi: ExtensionAPI): SessionModelOverride | undefined {
	const provider = ctx.model?.provider?.trim();
	const model = ctx.model?.id?.trim();
	const thinking = typeof pi.getThinkingLevel === "function" ? pi.getThinkingLevel() : undefined;
	const thinkingLevel = isThinkingLevel(thinking) ? thinking : undefined;
	const override: SessionModelOverride = {
		...(provider && model ? { provider, model } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
	return override.provider || override.thinkingLevel ? override : undefined;
}

async function applySessionOverride(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	override: SessionModelOverride,
	isCurrent: () => boolean,
): Promise<void> {
	if (override.provider && override.model) {
		const label = `${override.provider}/${override.model}`;
		const alreadySelected = ctx.model?.provider === override.provider && ctx.model?.id === override.model;
		if (!alreadySelected) {
			const found = ctx.modelRegistry?.find(override.provider, override.model);
			if (!found) {
				ctx.ui.notify(`Configured implementation model ${label} was not found; keeping the session's current model.`, "warning");
			} else if (typeof pi.setModel === "function") {
				try {
					const ok = await pi.setModel(found);
					if (!isCurrent()) return;
					if (!ok) {
						ctx.ui.notify(`Configured implementation model ${label} has no available authentication; keeping the session's current model.`, "warning");
					}
				} catch (error) {
					if (!isCurrent()) return;
					const detail = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`Could not switch to configured implementation model ${label} (${detail}); keeping the session's current model.`, "warning");
				}
			}
		}
	}
	if (!isCurrent()) return;
	if (override.thinkingLevel && typeof pi.setThinkingLevel === "function") {
		pi.setThinkingLevel(override.thinkingLevel);
	}
}

/**
 * Why the confirmed objective would not do what the user confirmed under the
 * current pi-goal-x settings, or undefined when it still does. A confirmation
 * recorded before settings were kept is checked against the length limit only.
 */
function settingsChange(
	confirmedWith: ConfirmedSettings | undefined,
	current: { objectiveMaxChars?: number; contractsDisabled: boolean },
	objective: string,
): string | undefined {
	if (current.objectiveMaxChars && objective.length > current.objectiveMaxChars) {
		return `The confirmed goal is ${objective.length} characters, over pi-goal-x's objectiveMaxChars of ${current.objectiveMaxChars}.`;
	}
	if (confirmedWith && confirmedWith.contractsDisabled !== current.contractsDisabled) {
		return `pi-goal-x's disableContracts changed since the goal was confirmed, so its verification contract would behave differently.`;
	}
	return undefined;
}

function approvedPlanMessage(cwd: string, slug: string): string {
	return `Implement the approved plan in ${path.relative(cwd, planPaths(cwd, slug).design)}.`;
}

/** Read the destination without opening it for writes. A partial setup can be retried. */
function savedHandoff(cwd: string, source: string, destination: string, plan: ConfirmedPlan): "unseeded" | "pending" | "handled" {
	let entries;
	try {
		entries = parseSessionEntries(fs.readFileSync(destination, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "unseeded";
		throw error;
	}
	if (!entries.length) return "unseeded";
	const header = entries[0];
	if (header?.type !== "session" || header.parentSession !== source || header.cwd !== cwd) {
		throw new Error("The saved implementation session no longer matches this plan's source session.");
	}
	const kickoff = approvedPlanMessage(cwd, plan.slug);
	if (!entries.some((entry) => entry?.type === "message" && entry.message?.role === "user" && entry.message.content === kickoff)) return "unseeded";
	const seed = entries.find((entry) => entry?.type === "custom" && entry.customType === STATE_ENTRY);
	const initial = restoreDraftState(seed ? [seed] : []);
	if (initial.phase !== "confirmed" || initial.slug !== plan.slug || initial.objective !== plan.objective) {
		throw new Error("The saved implementation session no longer has this plan's confirmation.");
	}
	const current = restoreDraftState(SessionManager.inMemory(cwd, undefined, entries).getBranch());
	return current.phase === "confirmed" && current.slug === plan.slug ? "pending" : "handled";
}

export default function goalPlan(pi: ExtensionAPI, options: GoalPlanOptions = {}): void {
	const settingsDir = () => options.agentDir ?? getAgentDir();
	let state: DraftState = { phase: "idle" };
	let sectionActive = false;
	/** The run in which the user confirmed: its remaining tool calls are blocked, and it hands off when it settles. */
	let confirmingRun = false;
	/** A hand-off found the session busy: try again, with the same intent, when the run that took over settles. */
	let handoffOnSettle: { force: boolean } | undefined;
	let handoffInFlight = false;
	let freshSession: { destination?: string } | undefined;
	let proposing = false;
	/** Bumped when the session goes away, so a callback of the old session does nothing. */
	let generation = 0;
	/** Between session_shutdown and the next session_start nothing may act on the old session. */
	let shutDown = false;
	const events = pi.events as EventBus;
	const goalXLoaded = () => isGoalXLoaded(pi.getCommands());

	const showStatus = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		const text = state.phase === "drafting" ? `plan: ${state.slug}` : state.phase === "confirmed" ? `plan confirmed: /${START_GOAL_COMMAND}` : undefined;
		ctx.ui.setStatus(STATUS_KEY, text);
	};
	const setState = (next: DraftState, ctx: ExtensionContext) => {
		pi.appendEntry(STATE_ENTRY, next);
		state = next;
		showStatus(ctx);
	};
	const restore = (ctx: ExtensionContext, announce = true) => {
		generation++;
		shutDown = false;
		state = restoreDraftState(ctx.sessionManager.getBranch());
		// The replayed prompt may still carry the section; a stray removal is harmless.
		sectionActive = true;
		confirmingRun = false;
		handoffOnSettle = undefined;
		handoffInFlight = false;
		freshSession = undefined;
		proposing = false;
		const source = ctx.sessionManager.getSessionFile();
		if (source && state.phase === "confirmed" && state.handoffSession) {
			try {
				const replacement = savedHandoff(ctx.cwd, source, state.handoffSession, state);
				if (replacement === "handled") {
					setState({ phase: "idle" }, ctx);
					return;
				}
			} catch {
				// Keep the confirmation. The retry command reports the error if it persists.
			}
		}
		showStatus(ctx);
		if (announce && state.phase === "confirmed" && ctx.hasUI) {
			ctx.ui.notify(`A confirmed plan is waiting to finish its handoff. Run /${START_GOAL_COMMAND} to continue.`, "info");
		}
	};
	const planDir = (ctx: ExtensionContext, slug: string) => path.relative(ctx.cwd, planPaths(ctx.cwd, slug).root);

	pi.registerCommand("plan", {
		description: "Draft a design in 3 stages, then hand it to pi-goal-x as a goal. With a plan in progress, the text is new input for it.",
		handler: async (args, ctx) => {
			const topic = args.trim();
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the current run to settle before /plan.", "warning");
				return;
			}
			if (state.phase === "confirmed") {
				ctx.ui.notify(`The confirmed plan ${planDir(ctx, state.slug)} is waiting to finish its handoff. Run /${START_GOAL_COMMAND} first, or /plan-cancel to drop it.`, "warning");
				return;
			}
			if (!topic) {
				ctx.ui.notify(
					state.phase === "drafting"
						? `Drafting ${planDir(ctx, state.slug)}. Use /plan <input> to continue it or /plan-cancel to stop.`
						: "Provide a topic: /plan <what to build>",
					"info",
				);
				return;
			}
			const resumed = state.phase === "drafting";
			if (state.phase === "idle") {
				let slug: string;
				try {
					slug = createPlan(ctx.cwd, topic, new Date());
				} catch (error) {
					ctx.ui.notify(`Could not create the plan directory: ${error instanceof Error ? error.message : String(error)}`, "error");
					return;
				}
				setState({ phase: "drafting", slug, topic }, ctx);
				if (!goalXLoaded()) ctx.ui.notify("pi-goal-x is not loaded: the plan can be drafted, but no goal can be created from it until it is installed and loaded.", "warning");
			}
			pi.sendMessage({ customType: MESSAGE_TYPE, content: draftingStartMessage(topic, resumed), display: true }, { triggerTurn: true });
		},
	});

	pi.registerCommand("plan-cancel", {
		description: "Stop drafting the current plan, or drop a confirmed plan that has no goal yet. Its files stay in .pi/plans/.",
		handler: async (_args, ctx) => {
			if (state.phase === "idle") {
				ctx.ui.notify("No plan is being drafted.", "info");
				return;
			}
			if (!ctx.isIdle() || handoffInFlight) {
				ctx.ui.notify("Wait for the current run to settle before /plan-cancel.", "warning");
				return;
			}
			const where = planDir(ctx, state.slug);
			setState({ phase: "idle" }, ctx);
			ctx.ui.notify(`Plan stopped. The files stay in ${where}/.`, "info");
		},
	});

	/**
	 * Create the confirmed plan's goal, unless this session's focused goal
	 * already is it. Without `force`, a request that went out earlier without
	 * an answer is not repeated: the goal may exist without being focused.
	 */
	const startGoal = async (ctx: ExtensionCommandContext, force: boolean) => {
		if (state.phase !== "confirmed") {
			ctx.ui.notify("No confirmed plan is waiting for a goal.", "info");
			return;
		}
		if (handoffInFlight || shutDown) return;
		const deferUntilSettled = () => {
			handoffOnSettle = { force: force || (handoffOnSettle?.force ?? false) };
			ctx.ui.notify("The goal is created once the current run settles.", "info");
		};
		if (!ctx.isIdle()) return deferUntilSettled();
		const { clearContext, handoffSession, ...confirmed } = state;
		const mine = generation;
		handoffInFlight = true;
		try {
			if (clearContext) {
				const parentSession = ctx.sessionManager.getSessionFile();
				if (!parentSession) {
					ctx.ui.notify("Clearing context requires a saved session so the drafting history can be recovered.", "warning");
					return;
				}
				const kickoff = approvedPlanMessage(ctx.cwd, confirmed.slug);
				const options: NonNullable<Parameters<ExtensionCommandContext["switchSession"]>[1]> = {
					withSession: async (replacement) => {
						await replacement.sendUserMessage(`/${START_GOAL_COMMAND}${force ? " force" : ""}`, { expandPromptTemplates: true });
					},
				};
				try {
					const saved = handoffSession ? savedHandoff(ctx.cwd, parentSession, handoffSession, confirmed) : undefined;
					if (saved === "handled") {
						setState({ phase: "idle" }, ctx);
						ctx.ui.notify("The plan has already been handed off to its implementation session.", "info");
						return;
					}
					const reservation: { destination?: string } = {};
					const resumeSaved = saved === "pending" && handoffSession;
					if (!resumeSaved) freshSession = reservation;
					const result = resumeSaved
						? await ctx.switchSession(resumeSaved, options)
						: await ctx.newSession({
							...options,
							parentSession,
							setup: async (session) => {
								if (!reservation.destination || reservation.destination !== session.getSessionFile()) {
									throw new Error("The drafting session could not save the handoff.");
								}
								session.appendCustomEntry(STATE_ENTRY, confirmed);
								// The user message persists the confirmation, even if goal creation fails.
								session.appendMessage({ role: "user", content: kickoff, timestamp: Date.now() });
							},
						});
					if (result.cancelled && mine === generation) {
						ctx.ui.notify(`Session switch cancelled. Run /${START_GOAL_COMMAND} to retry.`, "warning");
					}
				} catch (error) {
					if (mine !== generation) throw error;
					ctx.ui.notify(`Could not open the implementation session: ${error instanceof Error ? error.message : String(error)}. Run /${START_GOAL_COMMAND} to retry.`, "error");
				}
				return;
			}
			const marker = blueprintReference(ctx.cwd, confirmed.slug);
			const sessionId = ctx.sessionManager.getSessionId();
			const existing = await focusedGoalObjective(events, sessionId);
			if (mine !== generation) return;
			if (!existing.ok) {
				ctx.ui.notify(`Could not create the goal: pi-goal-x did not answer whether the plan's goal already exists. Run /${START_GOAL_COMMAND} to retry.`, "warning");
				return;
			}
			if (existing.objective?.split("\n").some((line) => line.startsWith(`${marker} `))) {
				setState({ phase: "idle" }, ctx);
				ctx.ui.notify("The goal for this plan already exists and is focused.", "info");
				return;
			}
			if (confirmed.sent && !force) {
				ctx.ui.notify(
					`An earlier request for this plan's goal got no definite answer, so the goal may already exist without being focused. Check /goal-list (and /goal-focus it), or run /${START_GOAL_COMMAND} force to send the request again.`,
					"warning",
				);
				return;
			}
			// The goal must still do what the user confirmed: same contract behaviour, within the length limit.
			const settings = await goalCreationSettings(events, sessionId);
			if (mine !== generation) return;
			if (!settings.ok) {
				ctx.ui.notify(`Could not create the goal: pi-goal-x did not answer with its settings. Run /${START_GOAL_COMMAND} to retry.`, "warning");
				return;
			}
			const changed = settingsChange(confirmed.confirmedWith, settings, confirmed.objective);
			if (changed) {
				setState({ phase: "drafting", slug: confirmed.slug, topic: confirmed.topic }, ctx);
				ctx.ui.notify(`${changed} The plan is back in drafting: run /plan to propose it again under the current settings.`, "warning");
				return;
			}
			// pi-goal-x starts a new goal only when no run is in progress; a run may have started while we waited.
			if (!ctx.isIdle()) return deferUntilSettled();
			if (confirmed.newSessionOverride) {
				await applySessionOverride(pi, ctx, confirmed.newSessionOverride, () => mine === generation);
				if (mine !== generation) return;
				if (!ctx.isIdle()) return deferUntilSettled();
			}
			setState({ ...confirmed, sent: true }, ctx);
			const result = await createGoal(events, sessionId, confirmed.objective);
			if (mine !== generation) return;
			if (result.ok) {
				setState({ phase: "idle" }, ctx);
				ctx.ui.notify(`Goal created from the plan${result.title ? `: ${result.title}` : ""}.`, "info");
				return;
			}
			if (result.unknown) {
				ctx.ui.notify(`pi-goal-x gave no definite answer to the request for the goal (${result.message}); it may still have been created. Check /goal-list, or run /${START_GOAL_COMMAND} force to send it again.`, "warning");
				return;
			}
			// This request certainly did not run; an earlier one with an unknown result still may have.
			setState(confirmed, ctx);
			const retry = confirmed.sent
				? `An earlier request still has no definite answer: check /goal-list before /${START_GOAL_COMMAND} force.`
				: `Fix the cause, then run /${START_GOAL_COMMAND} again.`;
			ctx.ui.notify(`Could not create the goal: ${result.message} ${retry}`, "warning");
		} finally {
			if (mine === generation) {
				freshSession = undefined;
				handoffInFlight = false;
			}
		}
	};

	pi.registerCommand(START_GOAL_COMMAND, {
		description: "Create the pi-goal-x goal of a confirmed plan. Runs by itself after confirmation; use it after a reload or a failed hand-off. `force` resends a request that got no answer.",
		handler: async (args, ctx) => startGoal(ctx, args.trim() === "force"),
	});

	pi.registerTool({
		name: PROPOSE_TOOL,
		label: "Propose Plan Goal",
		description: "Finish plan drafting: show the goal contract to the user for confirmation. On confirmation a pi-goal-x goal is created with the plan as its execution blueprint.",
		promptSnippet: "Finish /plan drafting by proposing the goal contract for user confirmation.",
		promptGuidelines: ["Use propose_plan_goal only during /plan drafting, after the design and story breakdown are written. Call it on its own, not together with other tools."],
		// It asks the user and ends the run: never callable from codemode scripts,
		// and never run alongside other tools of the same batch.
		exposure: "model-only",
		executionMode: "sequential",
		parameters: Type.Object({
			objective: Type.String({ description: "One-sentence outcome" }),
			successCriteria: Type.Array(Type.String(), { description: "Observable evidence that the goal is done" }),
			constraints: Type.Array(Type.String(), { description: "Hard rules the implementation must respect" }),
			outOfScope: Type.Array(Type.String(), { description: "Explicitly excluded work" }),
			blockerRule: Type.String({ description: "What to do when blocked" }),
			verificationContract: Type.Optional(Type.String({ description: "Optional, one line: evidence required before completion. A command pi-goal-x should run itself goes only here, as Verify command: `npm test`" })),
		}),
		async execute(_toolCallId, params: GoalProposal, signal, _onUpdate, ctx) {
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true, details: undefined });
			if (state.phase !== "drafting") return fail("No plan is being drafted. Start one with /plan <topic>.");
			if (proposing) return fail(`Another ${PROPOSE_TOOL} is already waiting for the user. Propose once.`);
			const problem = proposalProblem(params) ?? planProblem(planPaths(ctx.cwd, state.slug), ctx.cwd);
			if (problem) return fail(`${PROPOSE_TOOL} rejected: ${problem}`);
			if (!ctx.hasUI) return fail(`${PROPOSE_TOOL} needs an interactive session to ask for confirmation.`);
			if (!goalXLoaded()) return fail(`${PROPOSE_TOOL} rejected: pi-goal-x is not loaded, so no goal can be created. Tell the user to install it (pi install npm:pi-goal-x) and /reload, then propose again.`);
			const settings = await goalCreationSettings(events, ctx.sessionManager.getSessionId());
			if (!settings.ok) return fail(`${PROPOSE_TOOL} could not read pi-goal-x's settings (no answer). Try again.`);
			const objective = buildGoalObjective(params, ctx.cwd, state.slug, settings.contractsDisabled);
			if (settings.objectiveMaxChars && objective.length > settings.objectiveMaxChars) {
				return fail(`${PROPOSE_TOOL} rejected: the goal is ${objective.length} characters and pi-goal-x's objectiveMaxChars is ${settings.objectiveMaxChars}. Shorten the contract fields; the plan files keep the detail.`);
			}
			const command = verifyCommand(params);
			const commandNote = !command
				? ""
				: settings.contractsDisabled
					? `\n\nCompletion contracts are disabled in pi-goal-x (disableContracts): the verification contract is left out and this command will not run:\n  ${command}`
					: `\n\npi-goal-x will run this command itself before the completion audit:\n  ${command}`;
			const canClearContext = ctx.sessionManager.getSessionFile() !== undefined;
			const planSettings = loadGoalPlanSettings(settingsDir());
			for (const warning of planSettings.warnings) ctx.ui.notify(warning, "warning");
			const preset = planSettings.newSessionPreset;
			const clearPresetChoice = preset ? `${CLEAR_CONTEXT} (${formatSessionOverride(preset)})` : undefined;
			const clearCurrentChoice = preset ? `${CLEAR_CONTEXT} (follow current session)` : CLEAR_CONTEXT;
			const clearChoices = !canClearContext
				? []
				: clearPresetChoice
					? planSettings.newSessionMode === "current"
						? [clearCurrentChoice, clearPresetChoice]
						: [clearPresetChoice, clearCurrentChoice]
					: [CLEAR_CONTEXT];
			const choices = [KEEP_CONTEXT, ...clearChoices, KEEP_DRAFTING];
			proposing = true;
			let choice: string | undefined;
			try {
				choice = await confirmGoalProposal(ctx, {
					title: "Create this goal and start implementing it?",
					body: `${objective}${commandNote}`,
					choices,
					signal,
				});
			} finally {
				proposing = false;
			}
			if (signal?.aborted) return fail("The run was cancelled while waiting for confirmation; the plan is still being drafted.");
			if (state.phase !== "drafting") return fail("The plan changed while waiting for confirmation; nothing was created.");
			const choseClearPreset = canClearContext && clearPresetChoice !== undefined && choice === clearPresetChoice;
			const choseClearCurrent = canClearContext && choice === clearCurrentChoice;
			const choseClear = choseClearPreset || choseClearCurrent;
			if (choice !== KEEP_CONTEXT && !choseClear) {
				return {
					content: [{ type: "text" as const, text: "The user did not confirm the goal. Keep drafting: ask what to change, update the plan, then propose again." }],
					details: { confirmed: false },
				};
			}
			const confirmedWith: ConfirmedSettings = {
				contractsDisabled: settings.contractsDisabled,
				...(settings.objectiveMaxChars ? { objectiveMaxChars: settings.objectiveMaxChars } : {}),
			};
			const newSessionOverride = choseClear
				? resolveNewSessionOverride(choseClearPreset ? preset : undefined, currentSessionOverride(ctx, pi))
				: undefined;
			setState({
				phase: "confirmed", slug: state.slug, topic: state.topic, objective, confirmedWith,
				...(choseClear ? { clearContext: true } : {}),
				...(newSessionOverride ? { newSessionOverride } : {}),
			}, ctx);
			confirmingRun = true;
			return {
				content: [{ type: "text" as const, text: "Confirmed. Plan drafting has ended; the goal is created when this response ends. Stop here without further tool calls." }],
				details: { confirmed: true, objective },
				terminate: true,
			};
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		if (confirmingRun) {
			return { block: true, reason: "The plan is confirmed and its goal is created when this response ends. Stop without further tool calls.", terminate: true };
		}
		if (state.phase !== "drafting") return undefined;
		return gateDraftingToolCall({
			realPlanRoot: realPlanRoot(ctx.cwd, state.slug),
			planDir: planDir(ctx, state.slug),
			cwd: ctx.cwd,
			toolName: event.toolName,
			input: event.input,
		});
	});

	// A batch whose other calls ran before the confirmation does not terminate
	// by itself; stop the run here instead of asking the model again.
	pi.on("turn_end", async (event, ctx) => {
		if (confirmingRun && event.toolResults.length > 1) ctx.abort();
		return undefined;
	});

	// The drafting instructions ride the structured system prompt while a plan
	// is drafted, and are removed (null) once after it ends.
	pi.on("before_agent_start", async (event, ctx) => {
		const sections: Record<string, string | null> = event.systemPromptOptions.sections;
		if (state.phase === "drafting") {
			sections[SECTION_NAME] = draftingSection(ctx.cwd, state.slug);
			sectionActive = true;
		} else if (sectionActive) {
			sections[SECTION_NAME] = null;
			sectionActive = false;
		}
		return undefined;
	});

	pi.on("agent_settled", async () => {
		if (!confirmingRun && !handoffOnSettle) return;
		const force = handoffOnSettle?.force === true;
		confirmingRun = false;
		handoffOnSettle = undefined;
		// Pi defers a prompt sent while agent_settled is being delivered until
		// every handler has returned; an extension command then runs without a
		// model request.
		if (state.phase === "confirmed") void pi.sendUserMessage(`/${START_GOAL_COMMAND}${force ? " force" : ""}`, { expandPromptTemplates: true });
	});

	pi.on("session_start", async (event, ctx) => restore(ctx, event.reason !== "new"));
	pi.on("session_tree", async (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", async (event, ctx) => {
		// Pi reserves the file before shutdown and seeds it afterward. Keep the
		// source approval until the destination has taken over, including on retry.
		if (freshSession && event.reason === "new" && event.targetSessionFile && state.phase === "confirmed") {
			setState({ ...state, handoffSession: event.targetSessionFile }, ctx);
			freshSession.destination = event.targetSessionFile;
		}
		generation++;
		shutDown = true;
		confirmingRun = false;
		handoffOnSettle = undefined;
		handoffInFlight = false;
		freshSession = undefined;
		proposing = false;
	});
}
