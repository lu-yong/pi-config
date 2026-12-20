import { basename, sep } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type AnsiColor = "blue" | "magenta" | "yellow" | "cyan" | "red" | "green";

const ANSI_FG: Record<AnsiColor, number> = {
	red: 31,
	green: 32,
	yellow: 33,
	blue: 34,
	magenta: 35,
	cyan: 36,
};

const SEPARATOR = " • ";

const ICONS = {
	cwd: "\uf07c",
	gitBranch: "\ue725",
	gitDiff: "\ue702",
	tokens: "\u{f04f9}",
	cacheHit: "\u{f04ce}",
	totalTime: "\u{f13ab}",
	subagentCost: "\uf0d6",
	model: "\u{f06a9}",
	thinking: "\u{f0208}",
	context: "\u{f035b}",
} as const;

export const SUBAGENT_COST_STATUS_KEY = "subagent_cost";
const SUBAGENT_COST_MAX_FALLBACK_WIDTH = 12;

const CONTEXT_BAR_WIDTH = 16;
const CONTEXT_WARNING_PERCENT = 70;
const CONTEXT_DANGER_PERCENT = 90;

export interface SessionMetrics {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	firstTimestampMs: number | undefined;
}

export interface GitDiffCounts {
	insertions: number;
	deletions: number;
}

export interface FooterSnapshot {
	cwd: string;
	home?: string;
	gitBranch: string | null;
	gitDiff: GitDiffCounts;
	metrics: SessionMetrics;
	nowMs: number;
	modelId: string | undefined;
	thinkingLevel: string | undefined;
	contextTokens: number | undefined;
	contextMaxTokens: number | undefined;
	extensionStatuses: ReadonlyMap<string, string>;
}

export function fg(color: AnsiColor, text: string): string {
	return `\x1b[${ANSI_FG[color]}m${text}\x1b[39m`;
}

export function formatCwd(cwd: string, home = process.env.HOME): string {
	const normalized = replaceHome(cwd, home);
	const parts = normalized.split(/[\\/]+/).filter(Boolean);
	const isHome = normalized.startsWith("~");
	if (parts.length <= (isHome ? 3 : 2)) return normalized || basename(cwd) || sep;
	const prefix = isHome ? "~/…" : "…";
	return `${prefix}/${parts.slice(-2).join("/")}`;
}

function replaceHome(path: string, home: string | undefined): string {
	if (!home) return path;
	const trimmed = home.length > 1 ? home.replace(/[\\/]+$/, "") : home;
	if (!trimmed) return path;
	if (path === trimmed) return "~";
	const next = path[trimmed.length];
	if (path.startsWith(trimmed) && (next === "/" || next === "\\")) {
		return `~${path.slice(trimmed.length)}`;
	}
	return path;
}

export function formatCount(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return "0";
	if (value < 1000) return `${Math.round(value)}`;
	if (value < 1_000_000) return `${trimFixed(value / 1000, 1)}k`;
	return `${trimFixed(value / 1_000_000, 1)}m`;
}

function trimFixed(value: number, digits: number): string {
	return value.toFixed(digits).replace(/\.0$/, "");
}

export function formatCacheHitRate(metrics: SessionMetrics): string {
	const promptTokens =
		metrics.inputTokens + metrics.cacheReadTokens + metrics.cacheWriteTokens;
	const hitRate = promptTokens > 0 ? (metrics.cacheReadTokens / promptTokens) * 100 : 0;
	return `${hitRate.toFixed(1)}%`;
}

export function formatElapsed(firstMs: number | undefined, nowMs: number): string {
	if (firstMs === undefined || !Number.isFinite(firstMs)) return "0m";
	const ms = nowMs - firstMs;
	if (!Number.isFinite(ms) || ms <= 0) return "0m";
	const totalMinutes = Math.max(1, Math.floor(ms / 60_000));
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours === 0) return `${minutes}m`;
	return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g;

export function formatSubagentCost(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const cleaned = sanitizeStatusText(raw.replace(ANSI_SGR_RE, ""));
	if (!cleaned) return undefined;

	const match = cleaned.match(/\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)/);
	if (match) {
		const amount = Number.parseFloat(match[1]!.replace(/,/g, ""));
		if (!Number.isFinite(amount) || amount <= 0) return "$0";
		if (amount < 0.01) return "<$0.01";
		return `$${amount.toFixed(2)}`;
	}

	const stripped = cleaned.replace(/^(?:subagents?|total)\s*:\s*/i, "").trim();
	if (!stripped) return undefined;
	if (visibleWidth(stripped) <= SUBAGENT_COST_MAX_FALLBACK_WIDTH) return stripped;
	return truncateToWidth(stripped, SUBAGENT_COST_MAX_FALLBACK_WIDTH, "…").replace(
		ANSI_SGR_RE,
		"",
	);
}

export function formatContextBar(
	tokens: number | undefined,
	maxTokens: number | undefined,
): { text: string; color: AnsiColor } {
	const safeTokens =
		tokens !== undefined && Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
	const hasMax =
		maxTokens !== undefined && Number.isFinite(maxTokens) && maxTokens > 0;
	const percent = hasMax
		? Math.min(100, Math.max(0, (safeTokens / maxTokens) * 100))
		: 0;
	const filled = Math.round((percent / 100) * CONTEXT_BAR_WIDTH);
	const bar = `[${"█".repeat(filled)}${"░".repeat(CONTEXT_BAR_WIDTH - filled)}]`;
	const maxLabel = hasMax ? formatCount(maxTokens) : "0";
	const text = `${bar} ${formatCount(safeTokens)}/${maxLabel} (${Math.round(percent)}%)`;

	let color: AnsiColor = "blue";
	if (percent >= CONTEXT_DANGER_PERCENT) color = "red";
	else if (percent >= CONTEXT_WARNING_PERCENT) color = "yellow";

	return { text, color };
}

export function collectSessionMetrics(branch: readonly unknown[]): SessionMetrics {
	let inputTokens = 0;
	let outputTokens = 0;
	let cacheReadTokens = 0;
	let cacheWriteTokens = 0;
	let firstTimestampMs: number | undefined;

	for (const entry of branch) {
		if (!isRecord(entry)) continue;

		const message = isRecord(entry.message) ? entry.message : undefined;
		const ts =
			normalizeTimestamp(entry.timestamp) ??
			(message ? normalizeTimestamp(message.timestamp) : undefined);
		if (ts !== undefined && (firstTimestampMs === undefined || ts < firstTimestampMs)) {
			firstTimestampMs = ts;
		}

		if (message?.role !== "assistant") continue;
		const usage = isRecord(message.usage) ? message.usage : undefined;
		if (!usage) continue;

		inputTokens += numberOrZero(usage.input);
		outputTokens += numberOrZero(usage.output);
		cacheReadTokens += numberOrZero(usage.cacheRead);
		cacheWriteTokens += numberOrZero(usage.cacheWrite);
	}

	return {
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		firstTimestampMs,
	};
}

export interface CachedSessionState {
	metrics: SessionMetrics;
	contextTokens: number | undefined;
	contextMaxTokens: number | undefined;
}

export function createSessionStateCache(): {
	get(
		sessionId: string,
		leafId: string | null,
		model: unknown,
		compute: () => CachedSessionState,
	): CachedSessionState;
	reset(): void;
} {
	let cachedSessionId: string | undefined;
	let cachedLeafId: string | null | undefined;
	let cachedModel: unknown;
	let cachedState: CachedSessionState | undefined;

	return {
		get(
			sessionId: string,
			leafId: string | null,
			model: unknown,
			compute: () => CachedSessionState,
		): CachedSessionState {
			if (
				cachedState !== undefined &&
				sessionId === cachedSessionId &&
				leafId === cachedLeafId &&
				model === cachedModel
			) {
				return cachedState;
			}
			cachedSessionId = sessionId;
			cachedLeafId = leafId;
			cachedModel = model;
			cachedState = compute();
			return cachedState;
		},
		reset(): void {
			cachedSessionId = undefined;
			cachedLeafId = undefined;
			cachedModel = undefined;
			cachedState = undefined;
		},
	};
}

export function renderFooterLines(
	snapshot: FooterSnapshot,
	width: number,
	theme: Pick<Theme, "fg">,
): string[] {
	if (width <= 0) return [];

	const line1Left: string[] = [
		fg("blue", `${ICONS.cwd} ${formatCwd(snapshot.cwd, snapshot.home)}`),
	];
	if (snapshot.gitBranch) {
		line1Left.push(fg("magenta", `${ICONS.gitBranch} ${snapshot.gitBranch}`));
		line1Left.push(
			fg(
				"yellow",
				`${ICONS.gitDiff} (+${snapshot.gitDiff.insertions},-${snapshot.gitDiff.deletions})`,
			),
		);
	}

	const line1Right: string[] = [
		fg(
			"cyan",
			`${ICONS.tokens} ↑${formatCount(snapshot.metrics.inputTokens)} ↓${formatCount(snapshot.metrics.outputTokens)}`,
		),
		fg("cyan", `${ICONS.cacheHit} ${formatCacheHitRate(snapshot.metrics)}`),
		fg(
			"yellow",
			`${ICONS.totalTime} ${formatElapsed(snapshot.metrics.firstTimestampMs, snapshot.nowMs)}`,
		),
	];

	const subagentCost = formatSubagentCost(
		snapshot.extensionStatuses.get(SUBAGENT_COST_STATUS_KEY),
	);
	if (subagentCost) {
		line1Right.push(fg("green", `${ICONS.subagentCost} ${subagentCost}`));
	}

	const line2Left: string[] = [
		fg("cyan", `${ICONS.model} ${snapshot.modelId ?? "no-model"}`),
	];
	if (snapshot.thinkingLevel) {
		line2Left.push(fg("magenta", `${ICONS.thinking} ${snapshot.thinkingLevel}`));
	}

	const context = formatContextBar(snapshot.contextTokens, snapshot.contextMaxTokens);
	const line2Right: string[] = [fg(context.color, `${ICONS.context} ${context.text}`)];

	const lines = [
		composeFlexLine(line1Left.join(SEPARATOR), line1Right.join(SEPARATOR), width),
		composeFlexLine(line2Left.join(SEPARATOR), line2Right.join(SEPARATOR), width),
	];

	const statuses = [...snapshot.extensionStatuses.entries()]
		.filter(([key]) => key !== SUBAGENT_COST_STATUS_KEY)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([, value]) => sanitizeStatusText(value))
		.filter((value) => value.length > 0);

	if (statuses.length > 0) {
		const dimmed = statuses.map((status) => theme.fg("dim", status)).join(" ");
		lines.push(truncateToWidth(dimmed, width, "…"));
	}

	return lines;
}

function sanitizeStatusText(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function composeFlexLine(left: string, right: string, width: number): string {
	if (!right) return truncateToWidth(left, width, "…");
	const spaces = Math.max(1, width - visibleWidth(left) - visibleWidth(right));
	return truncateToWidth(`${left}${" ".repeat(spaces)}${right}`, width, "…");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function normalizeTimestamp(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value !== "string") return undefined;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function numberOrZero(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
