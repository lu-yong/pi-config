import assert from "node:assert/strict";
import { test } from "node:test";

import { type BranchEntry, countWorkingThreads, REGISTRY_DELTA_ENTRY, REGISTRY_ENTRY } from "./busy.ts";

const ROOT = "root-session";
const none: ReadonlySet<string> = new Set();

function full(id: string, threads: Array<[string, string]>, rootSessionId = ROOT): BranchEntry {
	return {
		type: "custom",
		id,
		customType: REGISTRY_ENTRY,
		data: { version: 1, rootSessionId, threads: threads.map(([path, state]) => ({ view: { path, state }, definition: {} })) },
	};
}

function delta(id: string, changes: unknown[], rootSessionId = ROOT): BranchEntry {
	return { type: "custom", id, customType: REGISTRY_DELTA_ENTRY, data: { version: 1, rootSessionId, changes } };
}

/** The sequence pi-subagent-manager 1.17.0 writes for one detached spawn (see a real session's registry entries). */
const spawned = (): BranchEntry[] => [
	full("a", [["/worker", "starting"]]),
	delta("b", [{ path: "/worker", view: { model: "m", thinkingLevel: "low" } }]),
	delta("c", [{ path: "/worker", view: { state: "running", status: "Working" } }]),
	delta("d", [{ thread: { view: { path: "/worker", state: "running", status: "Working" }, definition: {} } }]),
	delta("e", [{ path: "/worker", view: { inputTokens: 10, outputTokens: 2 } }]),
];

test("counts working threads through the writer's full-then-delta sequence", () => {
	assert.equal(countWorkingThreads(spawned(), ROOT, none), 1);
	const finished = [...spawned(), delta("f", [{ path: "/worker", view: { state: "completed", status: "Completed" } }])];
	assert.equal(countWorkingThreads(finished, ROOT, none), 0);
	const two = [...spawned(), delta("f", [{ thread: { view: { path: "/worker/child", state: "starting" } } }])];
	assert.equal(countWorkingThreads(two, ROOT, none), 2, "nested threads count too");
});

test("only starting and running are working", () => {
	const branch = [full("a", [["/one", "starting"], ["/two", "running"], ["/three", "completed"], ["/four", "paused"], ["/five", "stopped"], ["/six", "failed"]])];
	assert.equal(countWorkingThreads(branch, ROOT, none), 2);
});

test("replay starts from the latest full registry", () => {
	const branch = [full("a", [["/one", "running"], ["/two", "running"]]), full("b", [["/one", "completed"]])];
	assert.equal(countWorkingThreads(branch, ROOT, none), 0);
});

test("a delta clearing state wins over the same delta's view, as the manager applies them", () => {
	const branch = [...spawned(), delta("f", [{ path: "/worker", view: { state: "running" }, cleared: ["state"] }])];
	assert.equal(countWorkingThreads(branch, ROOT, none), 0);
});

test("history the manager would refuse counts as no work", () => {
	assert.equal(countWorkingThreads([delta("a", [{ thread: { view: { path: "/one", state: "running" } } }])], ROOT, none), 0, "no full registry");
	assert.equal(countWorkingThreads([full("a", [["/one", "running"]], "other")], ROOT, none), 0, "latest full for another root");
	assert.equal(
		countWorkingThreads([full("a", [["/one", "running"]]), full("b", [["/two", "running"]], "other")], ROOT, none),
		0,
		"a later full for another root replaces ours",
	);
	const completed = [...spawned(), delta("f", [{ path: "/worker", view: { state: "completed" } }])];
	assert.equal(countWorkingThreads([...completed, delta("g", [{ path: "/worker", view: { state: "running" } }], "other")], ROOT, none), 0, "delta for another root");
	const wrongVersion: BranchEntry = { ...full("a", [["/one", "running"]]), data: { version: 2, rootSessionId: ROOT, threads: [{ view: { path: "/one", state: "running" } }] } };
	assert.equal(countWorkingThreads([wrongVersion], ROOT, none), 0, "unknown version");
	assert.equal(countWorkingThreads([...spawned(), delta("f", [{ path: "/unknown", view: { state: "running" } }])], ROOT, none), 0, "delta for an unknown thread");
});

test("states written before the session attached are stale", () => {
	const branch = spawned();
	const attached = new Set(branch.map((entry) => entry.id));
	assert.equal(countWorkingThreads(branch, ROOT, attached), 0);
	const resumed = [...branch, delta("f", [{ path: "/worker", view: { state: "starting" } }])];
	assert.equal(countWorkingThreads(resumed, ROOT, attached), 1, "a thread resumed after attaching works again");
	const touched = [...branch, delta("f", [{ path: "/worker", view: { inputTokens: 20 } }])];
	assert.equal(countWorkingThreads(touched, ROOT, attached), 0, "later deltas without a state keep the stale state stale");
});

test("non-registry entries and malformed changes are skipped", () => {
	const branch: BranchEntry[] = [
		{ type: "message", id: "m" },
		{ type: "custom", id: "x", customType: "something-else", data: { threads: [{ view: { path: "/x", state: "running" } }] } },
		full("a", [["/one", "running"]]),
		delta("b", [null, { path: 7 }, { thread: { view: {} } }, { path: "/one", view: { state: 3 } }]),
	];
	assert.equal(countWorkingThreads(branch, ROOT, none), 0, "a non-string state is not working");
	assert.equal(countWorkingThreads(branch.slice(0, 3), ROOT, none), 1);
	assert.equal(countWorkingThreads([{ type: "custom", id: "a", customType: REGISTRY_ENTRY, data: "garbage" }], ROOT, none), 0);
});
