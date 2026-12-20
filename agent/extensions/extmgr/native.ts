/**
 * Unified read path for extmgr: owns the shared domain types, native
 * resolution through Pi's DefaultPackageManager.resolve(), live-loaded
 * annotation, and projection onto extmgr's package-only view (ADR-0002).
 *
 * I/O: settings/manifest/package reads happen inside the native resolver.
 * This module never writes and never installs: the `onMissing` hook returns
 * "skip", so a declared-but-missing package simply yields no rows.
 */

import { basename } from "node:path";
import {
	DefaultPackageManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** Shared environment injection: where the two settings tiers live. */
export interface ExtmgrEnv {
	/** Global agent directory (`~/.pi/agent`). */
	agentDir: string;
	/** Current project working directory. */
	cwd: string;
}

export type Tier = "global" | "project";
export type TierState = "on" | "off" | "unmanaged";

export interface ExtensionEntry {
	/** Canonical absolute posix path. */
	id: string;
	/** File basename, or rel-to-`extensions/` path for nested standalone files. */
	name: string;
	kind: "package" | "standalone";
	/** Settings source for package extensions. */
	packageSource?: string;
	/** Path relative to the package root (package extensions). */
	relPath?: string;
	/** Owning tier. */
	tier: Tier;
	states: {
		global: TierState;
		project: TierState;
		effective: "on" | "off";
	};
}

export interface SourceInfoLike {
	path: string;
	source: string;
	scope: string;
	origin: string;
}

export type LoadedEntry = ExtensionEntry & { loaded: boolean };

export interface Snapshot {
	/** Package extensions in resolved order (row order is picker.ts's). */
	packages: LoadedEntry[];
	/** Standalone extensions are not managed; only their count surfaces. */
	standaloneCount: number;
	/** Whether `target` matches any hidden standalone extension (name or source). */
	matchesStandalone(target: string): boolean;
}

/** Native PathMetadata (package-manager.d.ts), narrowed to what we map. */
interface PathMetadataLike {
	source: string;
	scope: "user" | "project" | "temporary";
	origin: "package" | "top-level";
	baseDir?: string;
	packageRoot?: string;
}

interface ResolvedResourceLike {
	path: string;
	enabled: boolean;
	metadata: PathMetadataLike;
}

/** One native resolve pass. `projectTrusted: false` yields the global-only
 * view (the project tier's settings are ignored entirely). */
async function resolveView(env: ExtmgrEnv, projectTrusted: boolean): Promise<ResolvedResourceLike[]> {
	const settingsManager = SettingsManager.create(env.cwd, env.agentDir, { projectTrusted });
	const manager = new DefaultPackageManager({
		cwd: env.cwd,
		agentDir: env.agentDir,
		settingsManager,
		builtinExtensions: [],
	});
	const resolved = await manager.resolve(() => Promise.resolve("skip"));
	return resolved.extensions as ResolvedResourceLike[];
}

/**
 * Derive the display name: a standalone file under one of the two tiers'
 * `extensions/` roots shows its path relative to that root (so sibling
 * `index.ts` files stay distinguishable); everything else shows its basename.
 */
function displayName(res: ResolvedResourceLike, env: ExtmgrEnv): string {
	if (res.metadata.origin === "top-level") {
		for (const root of [`${env.agentDir}/extensions`, `${env.cwd}/.pi/extensions`]) {
			if (res.path.startsWith(`${root}/`)) return res.path.slice(root.length + 1);
		}
	}
	return basename(res.path);
}

/** A live-source provider that throws is uninformative, not fatal. */
function safeSources(fn: () => SourceInfoLike[]): SourceInfoLike[] {
	try {
		return fn();
	} catch {
		return [];
	}
}

/** Merge live command/tool source metadata into enumerated entries: an
 * entry is loaded when some live SourceInfo was registered from its
 * canonical path (runtime ground truth). Pure — inputs are not mutated. */
export function annotateLoaded(entries: ExtensionEntry[], sources: SourceInfoLike[]): LoadedEntry[] {
	const livePaths = new Set(sources.map((s) => s.path));
	return entries.map((e) => ({ ...e, loaded: livePaths.has(e.id) }));
}

/**
 * Resolve the extension list through Pi's own resolver.
 *
 * Two passes rebuild the per-tier state matrix:
 * - the merged pass (project settings honored) is authoritative;
 * - the global-only pass (project settings ignored) supplies the global
 *   tier's own verdict for the same path.
 */
export async function resolveNative(env: ExtmgrEnv): Promise<ExtensionEntry[]> {
	const [merged, globalOnly] = await Promise.all([
		resolveView(env, true),
		resolveView(env, false),
	]);
	const globalVotes = new Map(globalOnly.map((res) => [res.path, res]));

	return merged.map((res): ExtensionEntry => {
		const meta = res.metadata;
		const tier: Tier = meta.scope === "user" ? "global" : "project";
		const globalVote = globalVotes.get(res.path);
		const global: TierState = globalVote ? (globalVote.enabled ? "on" : "off") : "unmanaged";
		const project: TierState = tier === "project" ? (res.enabled ? "on" : "off") : "unmanaged";
		const isPackage = meta.origin === "package";
		const root = meta.packageRoot;
		return {
			id: res.path,
			name: displayName(res, env),
			kind: isPackage ? "package" : "standalone",
			packageSource: isPackage ? meta.source : undefined,
			relPath: isPackage && root && res.path.startsWith(`${root}/`) ? res.path.slice(root.length + 1) : undefined,
			tier,
			states: {
				global,
				project,
				effective: res.enabled ? "on" : "off",
			},
		};
	});
}

/** One read pass: resolve both tiers, annotate live loads, split packages
 * from the hidden standalone count (while keeping standalone matching private). */
export async function loadSnapshot(env: ExtmgrEnv, liveSources?: () => SourceInfoLike[]): Promise<Snapshot> {
	const annotated = annotateLoaded(await resolveNative(env), safeSources(liveSources ?? (() => [])));
	const packages: LoadedEntry[] = [];
	const standalone: LoadedEntry[] = [];
	for (const entry of annotated) {
		if (entry.kind === "package") packages.push(entry);
		else standalone.push(entry);
	}
	return {
		packages,
		standaloneCount: standalone.length,
		matchesStandalone: (target: string) =>
			target.length > 0 && standalone.some((e) => e.name.includes(target)),
	};
}
