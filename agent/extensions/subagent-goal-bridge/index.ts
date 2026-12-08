/**
 * Tell pi-goal-x how many pi-subagent-manager threads are working, so an
 * active goal does not queue continuation turns while the main session only
 * waits for detached (`wait:false`) subagents. pi-subagent-manager wakes the
 * main session itself when they finish; when the count reaches zero
 * pi-goal-x may also continue on its own.
 *
 * pi-goal-x contract (docs/advanced-usage.md, "Holding while background work
 * runs"): `pi.events.emit("pi-goal:busy", { source, count })`. Without
 * pi-goal-x nobody listens and this extension has no effect.
 *
 * pi-subagent-manager pushes no event for thread state, so this adapter reads
 * its registry entries from the session branch: after every agent_* tool
 * result, at turn end and before the run settles (pi-goal-x schedules its
 * continuation after settling), and on a short poll for changes made while
 * the main session is idle. The poll only replays the branch when its leaf
 * moved.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { type BranchEntry, countWorkingThreads } from "./busy.ts";

export const GOAL_BUSY_EVENT = "pi-goal:busy";
export const BUSY_SOURCE = "pi-subagent-manager";
export const POLL_INTERVAL_MS = 2000;
const SUBAGENT_TOOL_PREFIX = "agent_";

export default function subagentGoalBridge(pi: ExtensionAPI): void {
	let ctx: ExtensionContext | undefined;
	let staleEntryIds: ReadonlySet<string> = new Set();
	let reported: number | undefined;
	let readAtLeaf: string | null | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;

	const report = (): void => {
		if (!ctx) return;
		let count = 0;
		try {
			const leaf = ctx.sessionManager.getLeafId();
			if (leaf === readAtLeaf) return;
			const branch = ctx.sessionManager.getBranch() as readonly BranchEntry[];
			count = countWorkingThreads(branch, ctx.sessionManager.getSessionId(), staleEntryIds);
			readAtLeaf = leaf;
		} catch {
			// A session that cannot be read holds nothing; the next call reads again.
			readAtLeaf = undefined;
		}
		if (count === reported) return;
		reported = count;
		pi.events.emit(GOAL_BUSY_EVENT, { source: BUSY_SOURCE, count });
	};

	// The manager restores working threads as interrupted on every start and
	// tree switch, so the states already on the branch are not live.
	const attach = (next: ExtensionContext): void => {
		ctx = next;
		try {
			staleEntryIds = new Set(next.sessionManager.getBranch().map((entry) => entry.id));
		} catch {
			staleEntryIds = new Set();
		}
		reported = undefined;
		readAtLeaf = undefined;
		report();
		if (!timer) {
			timer = setInterval(report, POLL_INTERVAL_MS);
			timer.unref?.();
		}
	};

	pi.on("session_start", async (_event, next) => attach(next));
	pi.on("session_tree", async (_event, next) => attach(next));
	pi.on("tool_result", async (event) => {
		if (event.toolName.startsWith(SUBAGENT_TOOL_PREFIX)) report();
	});
	pi.on("turn_end", async () => report());
	pi.on("agent_before_settle", async () => {
		report();
		return undefined;
	});
	pi.on("session_shutdown", async () => {
		if (timer) clearInterval(timer);
		timer = undefined;
		ctx = undefined;
	});
}
