export interface GitDiffCounts {
	insertions: number;
	deletions: number;
}

export interface ExecResult {
	stdout: string;
	code: number;
	killed?: boolean;
}

export type ExecFn = (
	command: string,
	args: string[],
	options: { cwd: string; timeout: number },
) => Promise<ExecResult>;

const EMPTY_DIFF: GitDiffCounts = { insertions: 0, deletions: 0 };
const DEFAULT_TTL_MS = 5000;
const GIT_TIMEOUT_MS = 500;

function parseShortstat(output: string | null | undefined): GitDiffCounts {
	if (!output) return EMPTY_DIFF;
	const insertions = /([0-9]+) insertion/.exec(output)?.[1];
	const deletions = /([0-9]+) deletion/.exec(output)?.[1];
	return {
		insertions: insertions ? Number(insertions) : 0,
		deletions: deletions ? Number(deletions) : 0,
	};
}

export interface GitDiffTracker {
	get(cwd: string, onChange: () => void): GitDiffCounts;
	invalidate(): void;
	dispose(): void;
}

export function createGitDiffTracker(
	exec: ExecFn,
	options: { ttlMs?: number; now?: () => number } = {},
): GitDiffTracker {
	const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
	const now = options.now ?? Date.now;

	let activeCwd: string | undefined;
	let cached: GitDiffCounts = EMPTY_DIFF;
	let fetchedAt = 0;
	let inFlight = false;
	let disposed = false;
	let generation = 0;

	return {
		get(cwd: string, onChange: () => void): GitDiffCounts {
			if (cwd !== activeCwd) {
				activeCwd = cwd;
				cached = EMPTY_DIFF;
				fetchedAt = 0;
				inFlight = false;
				generation += 1;
			}

			const current = now();
			if (!disposed && !inFlight && (fetchedAt === 0 || current - fetchedAt >= ttlMs)) {
				inFlight = true;
				generation += 1;
				const gen = generation;
				void exec("git", ["diff", "--shortstat", "HEAD"], {
					cwd,
					timeout: GIT_TIMEOUT_MS,
				})
					.then((result) => {
						if (disposed || gen !== generation) return;
						fetchedAt = now();
						const next =
							result.code === 0 && !result.killed
								? parseShortstat(result.stdout)
								: EMPTY_DIFF;
						if (
							next.insertions !== cached.insertions ||
							next.deletions !== cached.deletions
						) {
							cached = next;
							onChange();
						}
					})
					.catch(() => {
						if (disposed || gen !== generation) return;
						fetchedAt = now();
					})
					.finally(() => {
						if (gen === generation) {
							inFlight = false;
						}
					});
			}

			return cached;
		},

		invalidate(): void {
			fetchedAt = 0;
			inFlight = false;
			generation += 1;
		},

		dispose(): void {
			disposed = true;
			inFlight = false;
			generation += 1;
		},
	};
}
