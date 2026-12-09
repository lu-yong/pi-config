import assert from "node:assert/strict";
import { test } from "node:test";

import { createEventBus } from "@earendil-works/pi-coding-agent";

import { createGoal, focusedGoalRunning, GOAL_RPC_REPLY_PREFIX, GOAL_RPC_REQUEST, goalRpc } from "./rpc.ts";

type Request = { v: number; requestId: string; sessionId: string; method: string; params?: Record<string, unknown> };

function responder(answer: (request: Request) => unknown) {
	const events = createEventBus();
	const requests: Request[] = [];
	events.on(GOAL_RPC_REQUEST, (raw) => {
		const request = raw as Request;
		requests.push(request);
		const reply = answer(request);
		if (reply !== undefined) events.emit(`${GOAL_RPC_REPLY_PREFIX}${request.requestId}`, { v: 1, requestId: request.requestId, ...(reply as object) });
	});
	return { events, requests };
}

test("a request carries the protocol version, session and a unique id, and resolves with the reply", async () => {
	const { events, requests } = responder(() => ({ ok: true, data: { x: 1 } }));
	assert.deepEqual(await goalRpc(events, "s1", "snapshot"), { ok: true, data: { x: 1 } });
	await goalRpc(events, "s1", "snapshot");
	assert.equal(requests[0].v, 1);
	assert.equal(requests[0].sessionId, "s1");
	assert.notEqual(requests[0].requestId, requests[1].requestId);
	assert.equal("params" in requests[0], false);
});

test("an unanswered request times out as an error and stops listening", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { events, requests } = responder(() => undefined);
	const pending = goalRpc(events, "s1", "snapshot", undefined, 500);
	t.mock.timers.tick(500);
	const reply = await pending;
	assert.equal(reply.ok, false);
	assert.equal(reply.error?.code, "timeout");
	// A late reply after the timeout is ignored.
	events.emit(`${GOAL_RPC_REPLY_PREFIX}${requests[0].requestId}`, { ok: true });
});

test("createGoal runs goal-direct with the objective and reports the focused goal", async () => {
	const { events, requests } = responder(() => ({ ok: true, data: { ok: true, snapshot: { goal: { title: "Add CSV export", status: { code: "running" } } } } }));
	assert.deepEqual(await createGoal(events, "s1", "=== Goal ===\nObjective: x"), { ok: true, title: "Add CSV export" });
	assert.equal(requests[0].method, "action");
	assert.deepEqual(requests[0].params, { name: "command", id: "goal-direct", args: "=== Goal ===\nObjective: x" });
});

test("createGoal tells refusals before the command ran from results that may hide a created goal", async () => {
	for (const code of ["invalid_request", "session_mismatch", "unavailable", "unknown_method", "unknown_action", "not_found"]) {
		const refused = responder(() => ({ ok: false, error: { code, message: code } }));
		assert.deepEqual(await createGoal(refused.events, "s1", "x"), { ok: false, unknown: false, message: code }, code);
	}
	const failed = responder(() => ({ ok: false, error: { code: "failed", message: "snapshot crashed" } }));
	assert.deepEqual(await createGoal(failed.events, "s1", "x"), { ok: false, unknown: true, message: "snapshot crashed" }, "a failure after the command ran");
	const empty = responder(() => ({ ok: true, data: { ok: true, snapshot: { goal: null } } }));
	assert.equal((await createGoal(empty.events, "s1", "x") as { unknown: boolean }).unknown, true);
});

test("focusedGoalRunning is true only for a running focused goal, undefined when unknown", async () => {
	const running = responder(() => ({ ok: true, data: { goal: { status: { code: "running" } } } }));
	assert.equal(await focusedGoalRunning(running.events, "s1"), true);
	const paused = responder(() => ({ ok: true, data: { goal: { status: { code: "paused" } } } }));
	assert.equal(await focusedGoalRunning(paused.events, "s1"), false);
	const none = responder(() => ({ ok: true, data: { goal: null } }));
	assert.equal(await focusedGoalRunning(none.events, "s1"), false);
	const refused = responder(() => ({ ok: false, error: { code: "unavailable", message: "no session" } }));
	assert.equal(await focusedGoalRunning(refused.events, "s1"), undefined);
});
