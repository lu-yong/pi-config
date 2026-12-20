import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	loadSnapshot,
	type ExtmgrEnv,
	type ExtensionEntry,
	type LoadedEntry,
	type SourceInfoLike,
} from "./native.ts";
import { persistToggle } from "./toggle.ts";
import { openPickerSession, type PickerHost } from "./picker-session.ts";

/**
 * extmgr — in-session extension management for Pi.
 *
 * Interface layer: registers the `manage_extensions` tool and the
 * `/extmgr` command. Reads go through `native.ts` (`loadSnapshot`);
 * writes go through `toggle.ts` (`persistToggle`); the picker interaction
 * is owned by `picker-session.ts`.
 */

function defaultEnv(): ExtmgrEnv {
	return { agentDir: join(homedir(), ".pi", "agent"), cwd: process.cwd() };
}

// ---------------------------------------------------------------------------
// manage_extensions tool
// ---------------------------------------------------------------------------

function renderStateTable(entries: ExtensionEntry[]): string {
	const header = "| Name | Source | Tier | Global | Project | Effective |";
	const sep = "| --- | --- | --- | --- | --- | --- |";
	const rows = entries.map((e) => {
		const source = e.packageSource ?? "-";
		return `| ${e.name} | ${source} | ${e.tier} | ${e.states.global} | ${e.states.project} | ${e.states.effective} |`;
	});
	return [header, sep, ...rows].join("\n");
}

export function createManageExtensionsTool(env: ExtmgrEnv, liveSources?: () => SourceInfoLike[]): ToolDefinition {
	return {
		name: "manage_extensions",
		label: "Manage extensions",
		description:
			"List installed Pi extension packages with per-tier and effective states, or enable/disable a package at the global or project tier. Manages npm packages only — standalone extensions are not managed. Persists native Pi settings; changes apply after a reload.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("list"), Type.Literal("enable"), Type.Literal("disable")], {
				description: "list: show every package's state; enable/disable: toggle a package.",
			}),
			target: Type.Optional(Type.String({ description: "Package name (substring match), required for enable/disable." })),
			scope: Type.Optional(Type.Union([Type.Literal("global"), Type.Literal("project")], { description: "Write tier. Default: global." })),
		}),
		async execute(
			_toolCallId,
			params: ManageExtensionsParams,
			_signal,
			_onUpdate,
			ctx,
		): Promise<AgentToolResult<{ rows: LoadedEntry[]; result?: ToolMutationResult }>> {
			const snap = await loadSnapshot(env, liveSources);
			if (params.action === "list") {
				// Scope: extmgr manages package extensions only. Standalone
				// extensions are counted in the note, never listed or toggled.
				const note =
					snap.standaloneCount > 0
						? `\n\n(${snap.standaloneCount} standalone extension(s) present — not managed by extmgr)`
						: "";
				return {
					content: [{ type: "text", text: renderStateTable(snap.packages) + note }],
					details: { rows: snap.packages },
				};
			}

			// Mutation actions: resolve target to a package, persist, and
			// report resulting states from a fresh snapshot.
			const scope = params.scope ?? "global";
			const trusted = ctx?.isProjectTrusted?.() ?? true;
			const target = params.target?.trim() ?? "";
			if (!target) {
				return {
					content: [{ type: "text", text: "Missing required target package name for enable/disable." }],
					details: { result: { status: "error", detail: "missing-target" }, rows: snap.packages },
				};
			}

			const matched = snap.packages.filter(
				(e) => e.name.includes(target) || e.packageSource?.includes(target),
			);
			const pkgSources = [...new Set(matched.map((e) => e.packageSource!))];
			if (matched.length === 0) {
				const text = snap.matchesStandalone(target)
					? `"${target}" matches only standalone extension(s), which extmgr does not manage; toggle those via settings files.`
					: `No installed package matches "${target}". Call list to see names.`;
				return {
					content: [{ type: "text", text }],
					details: { result: { status: "error", detail: `target-not-found: ${target}` }, rows: snap.packages },
				};
			}
			if (pkgSources.length > 1) {
				return {
					content: [
						{
							type: "text",
							text: `"${target}" matches multiple packages: ${pkgSources.join(", ")}. Retry with an unambiguous target.`,
						},
					],
					details: { result: { status: "ambiguous", candidates: pkgSources }, rows: snap.packages },
				};
			}

			const source = pkgSources[0]!;
			const targetEntry = snap.packages.find((e) => e.packageSource === source)!;

			const out = await persistToggle({
				env,
				entries: snap.packages,
				target: targetEntry,
				action: params.action,
				scope,
				trusted,
			});
			if (!out.ok) {
				const status = out.reason === "unavailable-native-limitation" || out.reason === "untrusted-project" ? "unavailable" : "error";
				return {
					content: [{ type: "text", text: out.detail }],
					details: { result: { status, detail: out.detail }, rows: snap.packages },
				};
			}
			const after = await loadSnapshot(env, liveSources);
			const affected = after.packages.filter((e) => e.packageSource === source);
			const stillOnGlobally = affected.some((e) => e.states.global === "on");
			const note = scope === "project" && params.action === "disable" && stillOnGlobally ? " (still enabled globally)" : "";
			const text = [
				`${params.action === "disable" ? "Disabled" : "Enabled"} ${source} at the ${scope} tier${note}. Run /reload to apply.`,
				"",
				renderStateTable(affected),
			].join("\n");
			return {
				content: [{ type: "text", text }],
				details: { result: { status: "ok", entry: affected }, rows: after.packages },
			};
		},
	};
}

/**
 * What the `manage_extensions` schema accepts. Spelled out because the tool is
 * returned as a plain `ToolDefinition`, whose params are not inferred from the
 * schema.
 */
interface ManageExtensionsParams {
	action: "list" | "enable" | "disable";
	target?: string;
	scope?: "global" | "project";
}

export interface ToolMutationResult {
	status: "ok" | "unavailable" | "ambiguous" | "error";
	detail?: string;
	candidates?: string[];
	entry?: ExtensionEntry[];
}

// ---------------------------------------------------------------------------
// Extension factory
// ---------------------------------------------------------------------------

export default function extmgrExtension(pi: ExtensionAPI, env?: ExtmgrEnv): void {
	const e = env ?? defaultEnv();
	const liveSources = () => [
		...pi.getCommands().map((c) => c.sourceInfo),
		...pi.getAllTools().map((t) => t.sourceInfo),
	];
	pi.registerTool(createManageExtensionsTool(e, liveSources));
	pi.registerCommand("extmgr", {
		description: "Manage extension loading (interactive picker)",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify(
					"/extmgr requires interactive (TUI) mode. Use the manage_extensions tool instead.",
					"info",
				);
				return;
			}
			const session = await openPickerSession({ env: e, liveSources, host: ctx as unknown as PickerHost });
			void session.open();
		},
	});
}
