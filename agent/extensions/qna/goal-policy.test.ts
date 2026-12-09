import assert from "node:assert/strict";
import { test } from "node:test";

import { createEventBus } from "@earendil-works/pi-coding-agent";

import { ACTIVE_GOAL_QNA_BLOCK_MESSAGE, isQnaSuppressedByActiveGoal, rejectManualQnaForActiveGoal } from "./goal-policy.ts";
import { fakeGoalX } from "./test-fixtures.ts";

test("Q&A is suppressed only while this session's goal is running", async () => {
	for (const code of ["idle", "paused", "blocked", "budget_limited", "complete"]) {
		const { events } = fakeGoalX("s1", code);
		assert.equal(await isQnaSuppressedByActiveGoal({ events, sessionId: () => "s1" }), false, code);
	}
	const { events, requests } = fakeGoalX("s1", "running");
	assert.equal(await isQnaSuppressedByActiveGoal({ events, sessionId: () => "s1" }), true);
	assert.deepEqual((requests[0] as { method: string; v: number }).method, "snapshot");
});

test("no focused goal, another session, or no pi-goal-x leaves Q&A available", async (t) => {
	assert.equal(await isQnaSuppressedByActiveGoal({ events: fakeGoalX("s1", null).events, sessionId: () => "s1" }), false);
	assert.equal(await isQnaSuppressedByActiveGoal({ events: fakeGoalX("s1", "running").events, sessionId: () => "s2" }), false);

	assert.equal(await isQnaSuppressedByActiveGoal({ events: undefined, sessionId: () => "s1" }), false, "no event bus");
	const unreadable = () => { throw new Error("stale context"); };
	assert.equal(await isQnaSuppressedByActiveGoal({ events: fakeGoalX("s1", "running").events, sessionId: unreadable }), false, "unreadable session");

	t.mock.timers.enable({ apis: ["setTimeout"] });
	const silent = isQnaSuppressedByActiveGoal({ events: createEventBus(), sessionId: () => "s1" });
	t.mock.timers.tick(2_000);
	assert.equal(await silent, false, "an unanswered request times out as not running");
});

test("manual Q&A is rejected with a warning only while a goal is running", async () => {
	const notifications: Array<[string, "warning"]> = [];
	const notify = (message: string, level: "warning") => notifications.push([message, level]);

	assert.equal(await rejectManualQnaForActiveGoal({ events: fakeGoalX("s1", "paused").events, sessionId: () => "s1" }, notify), false);
	assert.equal(await rejectManualQnaForActiveGoal({ events: fakeGoalX("s1", "running").events, sessionId: () => "s1" }, notify), true);
	assert.deepEqual(notifications, [[ACTIVE_GOAL_QNA_BLOCK_MESSAGE, "warning"]]);
});
