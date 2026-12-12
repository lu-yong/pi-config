import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import subagentGoalBridge from "./index.ts";

function harness() {
	const events = new EventEmitter();
	const reports: unknown[] = [];
	events.on("pi-goal:busy", (report) => reports.push(report));
	subagentGoalBridge({ events } as never);
	return { events, reports };
}

test("forwards absolute async counts, including a fresh session's zero", () => {
	const { events, reports } = harness();
	const counts = [0, 2, 1, 0, 0];
	for (const outstandingAsync of counts) events.emit("pi-subagent:activity", { outstandingAsync });
	assert.deepEqual(reports, counts.map((count) => ({ source: "pi-subagent-manager", count })));
});

test("malformed events neither release nor acquire a hold", () => {
	const { events, reports } = harness();
	for (const value of [null, undefined, "0", -1, 0.5, NaN, Infinity, 2 ** 53]) {
		events.emit("pi-subagent:activity", value);
		events.emit("pi-subagent:activity", { outstandingAsync: value });
	}
	assert.deepEqual(reports, []);
});
