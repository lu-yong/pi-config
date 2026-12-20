/**
 * Minimalist, high-performance Pi footer extension.
 *
 * Renders the user's two-line Nerd Font layout + extension status row without
 * touching ctx.ui.setEditorComponent(), keeping custom editor extensions such
 * as pi-subagent-manager working natively.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	collectSessionMetrics,
	renderFooterLines,
	type SessionMetrics,
} from "./format.ts";
import { createGitDiffTracker, type GitDiffTracker } from "./git-diff.ts";

interface CachedSessionState {
	metrics: SessionMetrics;
	contextTokens: number | undefined;
	contextMaxTokens: number | undefined;
}

function createSessionStateCache(): {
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
		get(sessionId, leafId, model, compute) {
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
		reset() {
			cachedSessionId = undefined;
			cachedLeafId = undefined;
			cachedModel = undefined;
			cachedState = undefined;
		},
	};
}

export default function minimalFooter(pi: ExtensionAPI): void {
	const sessionCache = createSessionStateCache();
	let gitDiff: GitDiffTracker | undefined;
	let requestRender: (() => void) | undefined;

	function apply(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;

		ctx.ui.setFooter((tui, theme, footerData) => {
			gitDiff?.dispose();
			const tracker = createGitDiffTracker((cmd, args, opts) => pi.exec(cmd, args, opts));
			gitDiff = tracker;
			requestRender = () => tui.requestRender();

			const unsubscribeBranch = footerData.onBranchChange(() => {
				tracker.invalidate();
				tui.requestRender();
			});

			return {
				dispose(): void {
					unsubscribeBranch();
					tracker.dispose();
					if (gitDiff === tracker) {
						gitDiff = undefined;
						requestRender = undefined;
					}
				},
				invalidate(): void {},
				render(width: number): string[] {
					const branch = footerData.getGitBranch();
					const diff = branch
						? tracker.get(ctx.cwd, () => tui.requestRender())
						: { insertions: 0, deletions: 0 };

					const sessionState = sessionCache.get(
						ctx.sessionManager.getSessionId(),
						ctx.sessionManager.getLeafId(),
						ctx.model,
						() => {
							const contextUsage = ctx.getContextUsage();
							return {
								metrics: collectSessionMetrics(ctx.sessionManager.getBranch()),
								contextTokens: contextUsage?.tokens ?? undefined,
								contextMaxTokens:
									contextUsage?.contextWindow ?? ctx.model?.contextWindow,
							};
						},
					);

					return renderFooterLines(
						{
							cwd: ctx.cwd,
							gitBranch: branch,
							gitDiff: diff,
							metrics: sessionState.metrics,
							nowMs: Date.now(),
							modelId: ctx.model?.id,
							thinkingLevel: ctx.model?.reasoning ? pi.getThinkingLevel() : undefined,
							contextTokens: sessionState.contextTokens,
							contextMaxTokens: sessionState.contextMaxTokens,
							extensionStatuses: footerData.getExtensionStatuses(),
						},
						width,
						theme,
					);
				},
			};
		});
	}

	pi.on("session_start", (_event, ctx) => {
		sessionCache.reset();
		apply(ctx);
	});

	pi.on("model_select", (_event, ctx) => {
		sessionCache.reset();
		if (requestRender) requestRender();
		else apply(ctx);
	});

	pi.on("thinking_level_select", () => {
		requestRender?.();
	});

	pi.on("session_tree", () => {
		sessionCache.reset();
		requestRender?.();
	});

	pi.on("session_compact", () => {
		sessionCache.reset();
		requestRender?.();
	});

	pi.on("agent_end", () => {
		sessionCache.reset();
		gitDiff?.invalidate();
		requestRender?.();
	});

	pi.on("session_shutdown", (_event, ctx) => {
		gitDiff?.dispose();
		gitDiff = undefined;
		requestRender = undefined;
		sessionCache.reset();
		if (ctx.hasUI) ctx.ui.setFooter(undefined);
	});
}
