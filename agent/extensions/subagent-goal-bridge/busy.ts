/**
 * Count the pi-subagent-manager threads that are really working, from the
 * registry entries it persists on the session branch. Pure: no Pi, no I/O.
 *
 * The manager appends a full registry (`pi-subagent:registry:v1`) and then
 * per-thread deltas (`pi-subagent:registry-delta:v1`). Replay follows its
 * `readRegistry` (pi-subagent-manager 1.17.0, dist/orch/registry.js): start
 * from the latest full registry, apply the deltas after it in order, merge a
 * delta's `view` before removing its `cleared` fields. History the manager
 * would refuse to restore — no full registry before a delta, a version other
 * than 1, a delta for another root — counts as no work. A latest full
 * registry for another root (a forked or copied branch) is not ours either.
 *
 * A Pi restart, reload or tree switch restores saved working threads as
 * interrupted (paused) in memory without rewriting the branch, so a
 * `starting`/`running` state written before that point is stale. The caller
 * passes the ids of the entries that existed at that point; a state set by
 * one of them never counts as working.
 *
 * Nothing here throws: a wrong count only delays or releases a goal
 * continuation, and pi-goal-x releases any hold after 60 minutes on its own.
 */

export const REGISTRY_ENTRY = "pi-subagent:registry:v1";
export const REGISTRY_DELTA_ENTRY = "pi-subagent:registry-delta:v1";

const WORKING_STATES: ReadonlySet<string> = new Set(["starting", "running"]);

/** The parts of a Pi session entry this module reads. */
export type BranchEntry = { type: string; id: string; customType?: string; data?: unknown };

type ThreadState = { state: unknown; setBy: string };

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isRegistryEntry(entry: BranchEntry): boolean {
	return entry.type === "custom" && (entry.customType === REGISTRY_ENTRY || entry.customType === REGISTRY_DELTA_ENTRY);
}

function threadOf(value: unknown, entryId: string): [string, ThreadState] | undefined {
	const view = record(record(value)?.view);
	if (!view || typeof view.path !== "string" || !view.path) return undefined;
	return [view.path, { state: view.state, setBy: entryId }];
}

/** The latest replayable registry state, or undefined when the manager would refuse it. */
function replay(entries: readonly BranchEntry[], rootSessionId: string): Map<string, ThreadState> | undefined {
	let fullIndex = -1;
	for (let index = entries.length - 1; index >= 0; index--) {
		if (entries[index].customType === REGISTRY_ENTRY) {
			fullIndex = index;
			break;
		}
	}
	if (fullIndex < 0) return undefined;
	const full = record(entries[fullIndex].data);
	if (full?.version !== 1 || full.rootSessionId !== rootSessionId || !Array.isArray(full.threads)) return undefined;
	const threads = new Map<string, ThreadState>();
	for (const item of full.threads) {
		const thread = threadOf(item, entries[fullIndex].id);
		if (thread) threads.set(...thread);
	}
	for (const entry of entries.slice(fullIndex + 1)) {
		const delta = record(entry.data);
		if (delta?.version !== 1 || delta.rootSessionId !== rootSessionId || !Array.isArray(delta.changes)) return undefined;
		for (const item of delta.changes) {
			const change = record(item);
			if (!change) continue;
			if ("thread" in change) {
				const thread = threadOf(change.thread, entry.id);
				if (thread) threads.set(...thread);
				continue;
			}
			if (typeof change.path !== "string") continue;
			const current = threads.get(change.path);
			if (!current) return undefined;
			const view = record(change.view);
			if (view && "state" in view) threads.set(change.path, { state: view.state, setBy: entry.id });
			if (Array.isArray(change.cleared) && change.cleared.includes("state")) {
				threads.set(change.path, { state: undefined, setBy: entry.id });
			}
		}
	}
	return threads;
}

/**
 * Number of threads of `rootSessionId` whose latest state is `starting` or
 * `running`, excluding states set by an entry in `staleEntryIds`.
 */
export function countWorkingThreads(
	branch: readonly BranchEntry[],
	rootSessionId: string,
	staleEntryIds: ReadonlySet<string>,
): number {
	const threads = replay(branch.filter(isRegistryEntry), rootSessionId);
	if (!threads) return 0;
	let working = 0;
	for (const { state, setBy } of threads.values()) {
		if (typeof state === "string" && WORKING_STATES.has(state) && !staleEntryIds.has(setBy)) working++;
	}
	return working;
}
