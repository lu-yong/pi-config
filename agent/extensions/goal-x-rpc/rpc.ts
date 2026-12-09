/**
 * Shared client for pi-goal-x's host RPC on the event bus (docs/host-rpc.md,
 * protocol v1): create a goal and read the focused goal (goal-plan), tell
 * whether the focused goal is running (qna). Going through the public RPC
 * keeps callers independent of pi-goal-x internals. Shared module: no
 * index.ts, so Pi does not load it as an extension.
 *
 * A request names the session; pi-goal-x refuses one for another session.
 * The reply arrives on its own channel after the work is done; no reply in
 * time is "unknown", never "no change".
 */

import { randomUUID } from "node:crypto";

export const GOAL_RPC_REQUEST = "pi-goal:rpc:v1:request";
export const GOAL_RPC_REPLY_PREFIX = "pi-goal:rpc:v1:reply:";
export const RPC_TIMEOUT_MS = 10_000;
/** pi-goal-x always registers this command, so it tells whether pi-goal-x is loaded. */
export const GOAL_X_COMMAND = "goal-settings";

export type EventBus = {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
};

export type GoalRpcReply = { ok: boolean; data?: unknown; error?: { code: string; message: string } };

export function isGoalXLoaded(commands: ReadonlyArray<{ name: string }>): boolean {
	return commands.some((command) => command.name === GOAL_X_COMMAND);
}

/** One request, its reply or a timeout. Pi's bus does not keep events, so the listener goes on first. */
export function goalRpc(
	events: EventBus,
	sessionId: string,
	method: string,
	params?: Record<string, unknown>,
	timeoutMs = RPC_TIMEOUT_MS,
): Promise<GoalRpcReply> {
	const requestId = `goal-x-rpc-${randomUUID()}`;
	return new Promise((resolve) => {
		let done = false;
		const finish = (reply: GoalRpcReply) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			stop();
			resolve(reply);
		};
		const stop = events.on(`${GOAL_RPC_REPLY_PREFIX}${requestId}`, (data) => {
			const reply = data as Partial<GoalRpcReply> | undefined;
			finish({ ok: reply?.ok === true, data: reply?.data, ...(reply?.error ? { error: reply.error } : {}) });
		});
		const timer = setTimeout(
			() => finish({ ok: false, error: { code: "timeout", message: "pi-goal-x did not answer in time." } }),
			timeoutMs,
		);
		timer.unref?.();
		events.emit(GOAL_RPC_REQUEST, { v: 1, requestId, sessionId, method, ...(params ? { params } : {}) });
	});
}

type SnapshotGoal = { title?: unknown; objective?: unknown; status?: { code?: unknown } } | null | undefined;

/**
 * Error codes pi-goal-x returns before it runs the command (docs/host-rpc.md;
 * extensions/goal-rpc.ts handleGoalRpcRequest and runAction): the goal was
 * certainly not created. Any other failure, `failed` included, can come after
 * the command ran.
 */
const NOT_RUN_CODES: ReadonlySet<string> = new Set(["invalid_request", "session_mismatch", "unavailable", "unknown_method", "unknown_action", "not_found"]);

/**
 * Create and start a regular goal, exactly as `/goal-direct <objective>`
 * would. `unknown` means the goal may have been created anyway (no answer,
 * a failure after the command ran, an answer without the goal): check before
 * sending it again.
 */
export async function createGoal(
	events: EventBus,
	sessionId: string,
	objective: string,
): Promise<{ ok: true; title?: string } | { ok: false; unknown: boolean; message: string }> {
	const reply = await goalRpc(events, sessionId, "action", { name: "command", id: "goal-direct", args: objective });
	if (!reply.ok) {
		const code = reply.error?.code ?? "";
		return { ok: false, unknown: !NOT_RUN_CODES.has(code), message: reply.error?.message ?? "pi-goal-x refused the goal." };
	}
	const goal = (reply.data as { snapshot?: { goal?: SnapshotGoal } } | undefined)?.snapshot?.goal;
	if (!goal) return { ok: false, unknown: true, message: "pi-goal-x answered, but no goal is focused afterwards." };
	return { ok: true, ...(typeof goal.title === "string" ? { title: goal.title } : {}) };
}

/** The focused goal's objective (cut at 12,000 characters by pi-goal-x), or none; `ok: false` when pi-goal-x cannot say. */
export async function focusedGoalObjective(events: EventBus, sessionId: string): Promise<{ ok: true; objective?: string } | { ok: false }> {
	const reply = await goalRpc(events, sessionId, "snapshot");
	if (!reply.ok) return { ok: false };
	const goal = (reply.data as { goal?: SnapshotGoal } | undefined)?.goal;
	return { ok: true, ...(typeof goal?.objective === "string" ? { objective: goal.objective } : {}) };
}

/** Whether this session's focused goal is running; undefined when pi-goal-x cannot say. */
export async function focusedGoalRunning(events: EventBus, sessionId: string, timeoutMs = 2_000): Promise<boolean | undefined> {
	const reply = await goalRpc(events, sessionId, "snapshot", undefined, timeoutMs);
	if (!reply.ok) return undefined;
	const goal = (reply.data as { goal?: SnapshotGoal } | undefined)?.goal;
	return goal?.status?.code === "running";
}

/** The pi-goal-x settings a goal created through goal-direct depends on; `ok: false` when pi-goal-x cannot say. */
export async function goalCreationSettings(
	events: EventBus,
	sessionId: string,
	timeoutMs = 2_000,
): Promise<{ ok: true; objectiveMaxChars?: number; contractsDisabled: boolean } | { ok: false }> {
	const reply = await goalRpc(events, sessionId, "settings", undefined, timeoutMs);
	const effective = (reply.data as { effective?: { objectiveMaxChars?: unknown; disableContracts?: unknown } } | undefined)?.effective;
	if (!reply.ok || !effective) return { ok: false };
	const limit = effective.objectiveMaxChars;
	return {
		ok: true,
		...(typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? { objectiveMaxChars: limit } : {}),
		contractsDisabled: effective.disableContracts === true,
	};
}
