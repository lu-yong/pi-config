/**
 * Unified write path for extmgr: plans one toggle action (`planToggle`, pure
 * and preserving ADR-0002's self-disable guard contract) and persists the
 * resulting `SettingsMutation` under an inter-process `proper-lockfile` lock
 * with atomic temp-file + rename replacement (`persistToggle`).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import type { ExtmgrEnv, ExtensionEntry, Tier } from "./native.ts";

/** Canonical path of extmgr's own entry file (self-detection). */
const selfEntryPath = fileURLToPath(new URL("./index.ts", import.meta.url));

export type ToggleAction = "enable" | "disable";
export type SettingsDoc = Record<string, unknown>;

export interface SettingsMutation {
	scope: Tier;
	/** Pure transform: returns the next document; must not mutate the input. */
	apply(doc: SettingsDoc): SettingsDoc;
}

export type PlanReason = "unavailable-native-limitation" | "untrusted-project" | "self-disable-unconfirmed";

export interface PlanInput {
	entry: ExtensionEntry;
	action: ToggleAction;
	scope: Tier;
	trusted: boolean;
	isSelf: boolean;
	selfConfirmed?: boolean;
	/** `package` = whole-package toggle (`extensions: []` / plain string);
	 * default `file` toggles one extension file. */
	level?: "file" | "package";
	/** Rel-to-package-root paths of every extension file the package declares
	 * (from enumeration); required for project-tier whole-package disable. */
	packageFiles?: string[];
	/** Tier roots, for standalone disable patterns (rel under the tier's
	 * extensions root, absolute elsewhere). */
	env: ExtmgrEnv;
}

export type PlanResult =
	| { ok: true; mutation: SettingsMutation }
	| { ok: false; reason: PlanReason; detail: string };

export interface PersistToggleInput {
	env: ExtmgrEnv;
	entries: ExtensionEntry[];
	target: ExtensionEntry;
	action: ToggleAction;
	scope: Tier;
	trusted: boolean;
	selfConfirmed?: boolean;
}

export type PersistToggleResult =
	| { ok: true }
	| { ok: false; detail: string; reason: PlanReason };

/** The persistence seam the picker session takes, so tests can observe or delay a write. */
export type ToggleFn = (input: PersistToggleInput) => Promise<PersistToggleResult>;

export class SettingsIoError extends Error {
	code: "malformed-settings" | "lock-timeout";
	path: string;

	constructor(code: "malformed-settings" | "lock-timeout", path: string, message: string) {
		super(message);
		this.code = code;
		this.path = path;
	}
}

function settingsPath(env: ExtmgrEnv, scope: Tier): string {
	return scope === "global" ? join(env.agentDir, "settings.json") : join(env.cwd, ".pi", "settings.json");
}

function parseOrThrow(path: string, raw: string | undefined): SettingsDoc {
	if (raw === undefined) return {};
	try {
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as SettingsDoc;
		throw new Error("not an object");
	} catch {
		throw new SettingsIoError("malformed-settings", path, `Settings file is not valid JSON: ${path}`);
	}
}

/** Locked read-modify-write with atomic replacement. Uses `mutation.scope` as
 * the single source of truth for which tier file is written. */
async function mutateSettings(env: ExtmgrEnv, mutation: SettingsMutation): Promise<SettingsDoc> {
	const path = settingsPath(env, mutation.scope);
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true });

	let release: () => Promise<void>;
	try {
		release = await lockfile.lock(path, {
			realpath: false,
			retries: { retries: 25, minTimeout: 20, maxTimeout: 100 },
		});
	} catch (error) {
		throw new SettingsIoError(
			"lock-timeout",
			path,
			`Could not acquire the settings lock for ${path}: ${(error as Error).message}`,
		);
	}

	let bodyFailed = false;
	try {
		let raw: string | undefined;
		try {
			raw = readFileSync(path, "utf-8");
		} catch {
			raw = undefined; // first write to this tier
		}
		const current = parseOrThrow(path, raw);
		const next = mutation.apply(current);

		const tmp = join(dir, `.${basename(path)}.extmgr-${process.pid}-${Date.now()}.tmp`);
		writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
		renameSync(tmp, path);
		return next;
	} catch (error) {
		bodyFailed = true;
		throw error;
	} finally {
		if (bodyFailed) await release().catch(() => {});
		else await release();
	}
}

/** Disable pattern for a standalone extension file. Files under the owning
 * tier's `extensions/` root use the rel-to-baseDir form (`pi config` parity);
 * files resolved from outside that root use the absolute path. */
function standaloneDisablePattern(id: string, scope: Tier, env: ExtmgrEnv): string {
	const roots = scope === "global" ? [`${env.agentDir}/extensions/`] : [`${env.cwd}/.pi/extensions/`];
	if (roots.some((root) => id.startsWith(root))) {
		const baseDir = scope === "global" ? env.agentDir : `${env.cwd}/.pi`;
		return `-${id.slice(baseDir.length + 1)}`;
	}
	return `-${id}`;
}

function appendExtensionPattern(pattern: string): (doc: SettingsDoc) => SettingsDoc {
	return (doc) => {
		const extensions = Array.isArray(doc.extensions) ? [...doc.extensions] : [];
		if (!extensions.includes(pattern)) extensions.push(pattern);
		return { ...doc, extensions };
	};
}

export function planToggle(input: PlanInput): PlanResult {
	const { entry, action, scope, level } = input;

	if (input.isSelf && input.action === "disable" && !input.selfConfirmed) {
		return {
			ok: false,
			reason: "self-disable-unconfirmed",
			detail:
				"Disabling extmgr turns off the extension that provides this manager itself. Confirm explicitly to proceed; you can recover later via `pi config` (Extensions) or by editing settings.json.",
		};
	}

	if (scope === "project" && !input.trusted) {
		return {
			ok: false,
			reason: "untrusted-project",
			detail:
				"This project is not trusted, so project-tier settings cannot be written. Grant project trust first (the trust prompt on next start, or Pi's project-trust flow), then retry.",
		};
	}

	if (level === "package") {
		if (entry.kind !== "package" || !entry.packageSource) {
			return {
				ok: false,
				reason: "unavailable-native-limitation",
				detail: "Whole-package toggles require a package target.",
			};
		}
		const source = entry.packageSource;
		if (action === "disable" && scope === "global") {
			// Convert the owning tier's entry to `{ source, extensions: [] }`:
			// disables all extensions while skills/prompts/themes stay declared.
			return { ok: true, mutation: { scope, apply: convertPackageEntry(source) } };
		}
		if (action === "enable" && scope === "global") {
			// Drop extension filters; simplify back to a plain string when no
			// other keys remain.
			return { ok: true, mutation: { scope, apply: simplifyPackageEntry(source) } };
		}
		if (action === "disable" && scope === "project") {
			// pi-config-parity delta over the same-identity global entry: one
			// `-rel` pattern per declared extension file (empty arrays are loader
			// no-ops and are never written).
			const patterns = (input.packageFiles ?? []).map((rel) => `-${rel}`);
			if (patterns.length === 0) {
				return {
					ok: false,
					reason: "unavailable-native-limitation",
					detail: `Package ${source} declares no extension files to disable.`,
				};
			}
			return { ok: true, mutation: { scope, apply: upsertProjectDelta(source, patterns) } };
		}
		return {
			ok: false,
			reason: "unavailable-native-limitation",
			detail: `Cannot ${action} package ${source} at the ${scope} tier in this slice.`,
		};
	}

	if (entry.kind === "standalone" && entry.tier === scope) {
		const pattern = standaloneDisablePattern(entry.id, scope, input.env);
		if (action === "disable") {
			return { ok: true, mutation: { scope, apply: appendExtensionPattern(pattern) } };
		}
		// Re-enable: remove the extmgr-authored disable pattern.
		return { ok: true, mutation: { scope, apply: removeExtensionPattern(pattern) } };
	}

	return {
		ok: false,
		reason: "unavailable-native-limitation",
		detail: `Cannot ${action} this ${entry.kind} extension at the ${scope} tier: the requested control cell is not expressible in native Pi settings.`,
	};
}

/** Plan and atomically persist a single toggle request. */
export async function persistToggle(input: PersistToggleInput): Promise<PersistToggleResult> {
	const { env, entries, target, action, scope, trusted, selfConfirmed } = input;
	const isPackage = target.kind === "package" && target.packageSource;
	const pkgFiles = isPackage
		? entries
				.filter((e) => e.packageSource === target.packageSource)
				.map((e) => e.relPath)
				.filter((p): p is string => Boolean(p))
		: [];
	const plan = planToggle({
		entry: target,
		action,
		scope,
		trusted,
		isSelf: target.id === selfEntryPath,
		selfConfirmed,
		level: isPackage ? "package" : "file",
		packageFiles: pkgFiles,
		env,
	});
	if (!plan.ok) {
		return { ok: false, detail: plan.detail, reason: plan.reason };
	}
	await mutateSettings(env, plan.mutation);
	return { ok: true };
}

function removeExtensionPattern(pattern: string): (doc: SettingsDoc) => SettingsDoc {
	return (doc) => {
		const extensions = Array.isArray(doc.extensions) ? doc.extensions.filter((p) => p !== pattern) : [];
		return { ...doc, extensions };
	};
}

/** Re-enable a package at its owning tier: drop extension filters and
 * simplify the entry back to a plain string when no other keys remain. */
function simplifyPackageEntry(source: string): (doc: SettingsDoc) => SettingsDoc {
	return (doc) => {
		const packages = Array.isArray(doc.packages) ? [...doc.packages] : [];
		const idx = packages.findIndex((p) => (typeof p === "string" ? p === source : p?.source === source));
		if (idx === -1) return doc;
		const current = packages[idx]!;
		if (typeof current === "string") return doc;
		const rest = { ...current };
		delete rest.extensions;
		const keys = Object.keys(rest);
		packages[idx] = keys.length === 1 && "source" in rest ? source : rest;
		return { ...doc, packages };
	};
}

/** Map a `packages` entry: string → `{ source, extensions: [] }`; object →
 * same with `extensions: []`. Leaves non-matching entries untouched, in order. */
function convertPackageEntry(source: string): (doc: SettingsDoc) => SettingsDoc {
	return (doc) => {
		const packages = Array.isArray(doc.packages) ? [...doc.packages] : [];
		const idx = packages.findIndex((p) => (typeof p === "string" ? p === source : p?.source === source));
		if (idx === -1) return doc;
		packages[idx] = { source, extensions: [] };
		return { ...doc, packages };
	};
}

/** Upsert the project-tier delta entry for `source`: append
 * `{ source, autoload: false, extensions: patterns }` when absent; merge into
 * an existing delta; an existing project-owned (replace) entry disables all
 * of its extensions instead. Unrelated entries stay untouched, in order. */
function upsertProjectDelta(source: string, patterns: string[]): (doc: SettingsDoc) => SettingsDoc {
	return (doc) => {
		const packages = Array.isArray(doc.packages) ? [...doc.packages] : [];
		const idx = packages.findIndex((p) => (typeof p === "string" ? p === source : p?.source === source));
		if (idx === -1) {
			packages.push({ source, autoload: false, extensions: patterns });
			return { ...doc, packages };
		}
		const current = packages[idx]!;
		if (typeof current === "string") {
			// Project-owned package: replace form, load none of its extensions.
			packages[idx] = { source, extensions: [] };
			return { ...doc, packages };
		}
		if (current.autoload === false) {
			const merged = [...(current.extensions ?? [])];
			for (const p of patterns) {
				if (!merged.includes(p)) merged.push(p);
			}
			packages[idx] = { ...current, extensions: merged };
			return { ...doc, packages };
		}
		packages[idx] = { ...current, extensions: [] };
		return { ...doc, packages };
	};
}
