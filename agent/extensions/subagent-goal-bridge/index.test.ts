import assert from "node:assert/strict";
import { test } from "node:test";

import { type BranchEntry, REGISTRY_DELTA_ENTRY, REGISTRY_ENTRY } from "./busy.ts";
import subagentGoalBridge, { BUSY_SOURCE, GOAL_BUSY_EVENT, POLL_INTERVAL_MS } from "./index.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

let nextId = 0;
const fullEntry = (threads: Array<[string, string]>): BranchEntry => ({
	type: "custom",
	id: `e${nextId++}`,
	customType: REGISTRY_ENTRY,
	data: { version: 1, rootSessionId: "root", threads: threads.map(([path, state]) => ({ view: { path, state } })) },
});
const stateEntry = (path: string, state: string): BranchEntry => ({
	type: "custom",
	id: `e${nextId++}`,
	customType: REGISTRY_DELTA_ENTRY,
	data: { version: 1, rootSessionId: "root", changes: [{ path, view: { state } }] },
});

function harness() {
	const handlers = new Map<string, Handler>();
	const emitted: Array<[string, unknown]> = [];
	const branch: BranchEntry[] = [];
	let reads = 0;
	let broken = false;
	const pi = {
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		events: { emit: (channel: string, data: unknown) => emitted.push([channel, data]), on: () => () => {} },
	};
	const ctx = {
		sessionManager: {
			getLeafId: () => branch.at(-1)?.id ?? null,
			getBranch: () => {
				if (broken) throw new Error("boom");
				reads++;
				return branch;
			},
			getSessionId: () => "root",
		},
	};
	subagentGoalBridge(pi as never);
	const fire = async (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx);
	const counts = () => emitted.map(([channel, data]) => {
		assert.equal(channel, GOAL_BUSY_EVENT);
		assert.equal((data as { source: string }).source, BUSY_SOURCE);
		return (data as { count: number }).count;
	});
	return {
		handlers,
		branch,
		fire,
		counts,
		reads: () => reads,
		breakSession: (value: boolean) => { broken = value; },
	};
}

test("registers only the events it needs", () => {
	const { handlers } = harness();
	assert.deepEqual([...handlers.keys()].sort(), [
		"agent_before_settle",
		"session_shutdown",
		"session_start",
		"session_tree",
		"tool_result",
		"turn_end",
	]);
});

test("reports after agent tools, turn ends and before settling, only when the count changes", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const { branch, fire, counts } = harness();
	await fire("session_start");
	assert.deepEqual(counts(), [0]);

	branch.push(fullEntry([["/worker", "starting"]]));
	await fire("tool_result", { toolName: "bash" });
	assert.deepEqual(counts(), [0], "non-agent tools do not trigger a read");
	await fire("tool_result", { toolName: "agent_spawn" });
	assert.deepEqual(counts(), [0, 1]);

	branch.push(stateEntry("/worker", "running"));
	await fire("turn_end");
	assert.deepEqual(counts(), [0, 1], "an unchanged count is not reported again");

	branch.push(stateEntry("/worker", "completed"));
	assert.equal(await fire("agent_before_settle"), undefined, "it never changes how the run settles");
	assert.deepEqual(counts(), [0, 1, 0]);
	await fire("session_shutdown");
});

test("polls while idle, replaying the branch only when its leaf moved", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const { branch, fire, counts, reads } = harness();
	branch.push(fullEntry([]));
	await fire("session_start");
	const afterAttach = reads();

	t.mock.timers.tick(POLL_INTERVAL_MS * 5);
	assert.equal(reads(), afterAttach, "an unchanged leaf is not replayed");

	branch.push(stateEntry("/missing", "running"), fullEntry([["/worker", "running"]]));
	t.mock.timers.tick(POLL_INTERVAL_MS);
	assert.deepEqual(counts(), [0, 1], "a thread started while idle (e.g. /agents) is picked up");
	branch.push(stateEntry("/worker", "completed"));
	t.mock.timers.tick(POLL_INTERVAL_MS);
	assert.deepEqual(counts(), [0, 1, 0], "a finished background thread releases the hold");
	assert.equal(reads(), afterAttach + 2);

	await fire("session_shutdown");
	branch.push(fullEntry([["/worker", "running"]]));
	t.mock.timers.tick(POLL_INTERVAL_MS * 3);
	assert.deepEqual(counts(), [0, 1, 0], "nothing is read after shutdown");
});

test("threads saved as working before a start or tree switch are not counted", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const { branch, fire, counts } = harness();
	branch.push(fullEntry([["/worker", "running"]]));
	await fire("session_start");
	assert.deepEqual(counts(), [0]);

	branch.push(stateEntry("/worker", "starting"));
	await fire("tool_result", { toolName: "agent_steer" });
	assert.deepEqual(counts(), [0, 1], "a resumed thread counts again");

	await fire("session_tree");
	assert.deepEqual(counts(), [0, 1, 0], "a tree switch re-reports from the new baseline");
	await fire("session_shutdown");
});

test("an unreadable session reports no work, does not throw, and is read again later", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const { branch, fire, counts, breakSession } = harness();
	await fire("session_start");
	branch.push(fullEntry([["/worker", "running"]]));
	await fire("tool_result", { toolName: "agent_spawn" });
	assert.deepEqual(counts(), [0, 1]);

	breakSession(true);
	await fire("turn_end");
	assert.deepEqual(counts(), [0, 1], "an unchanged leaf is not read again");
	branch.push(stateEntry("/worker", "running"));
	await fire("turn_end");
	assert.deepEqual(counts(), [0, 1, 0]);
	breakSession(false);
	t.mock.timers.tick(POLL_INTERVAL_MS);
	assert.deepEqual(counts(), [0, 1, 0, 1], "a failed read is retried even though the leaf did not move");

	breakSession(true);
	await fire("session_tree");
	assert.deepEqual(counts(), [0, 1, 0, 1, 0], "a tree switch reports its new baseline even when unreadable");
	breakSession(false);
	branch.push(stateEntry("/worker", "starting"));
	t.mock.timers.tick(POLL_INTERVAL_MS);
	assert.deepEqual(counts(), [0, 1, 0, 1, 0, 1]);
	await fire("session_shutdown");
});
