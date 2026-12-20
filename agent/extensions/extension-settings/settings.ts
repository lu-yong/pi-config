/**
 * Shared loader for repository-managed extension settings stored in
 * `~/.pi/agent/extensions-settings.json`, keyed by extension name.
 *
 * Keeps file I/O and top-level JSON parsing in one place while each extension
 * stays responsible for normalizing and validating its own section.
 */

import fs from "node:fs";
import path from "node:path";

export const EXTENSIONS_SETTINGS_FILE = "extensions-settings.json";

export interface ExtensionSectionResult {
	section: unknown;
	warnings: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Extract one extension's section from raw `extensions-settings.json` text.
 * Pure helper so callers and tests can exercise every error shape without I/O.
 */
export function extractExtensionSection(rawJson: string | undefined, key: string): ExtensionSectionResult {
	if (typeof rawJson !== "string" || rawJson.trim() === "") {
		return { section: undefined, warnings: [] };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return {
			section: undefined,
			warnings: [`${EXTENSIONS_SETTINGS_FILE} contains invalid JSON; using defaults.`],
		};
	}

	if (!isPlainObject(parsed)) {
		return {
			section: undefined,
			warnings: [`${EXTENSIONS_SETTINGS_FILE} must be a JSON object; ignoring it.`],
		};
	}

	return {
		section: parsed[key],
		warnings: [],
	};
}

/**
 * Read `~/.pi/agent/extensions-settings.json` (from `agentDir`) and return the
 * section for `key` along with any non-fatal top-level warnings.
 */
export function loadExtensionSection(agentDir: string, key: string): ExtensionSectionResult {
	const file = path.join(agentDir, EXTENSIONS_SETTINGS_FILE);
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { section: undefined, warnings: [] };
		}
		return {
			section: undefined,
			warnings: [`Could not read ${EXTENSIONS_SETTINGS_FILE}: ${error instanceof Error ? error.message : String(error)}`],
		};
	}
	return extractExtensionSection(raw, key);
}
