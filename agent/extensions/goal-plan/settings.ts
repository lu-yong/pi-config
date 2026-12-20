/**
 * Configuration for goal-plan, read from the `"goal-plan"` section of
 * `~/.pi/agent/extensions-settings.json`.
 *
 * Canonical shape:
 *   {
 *     "goal-plan": {
 *       "mode": "preset" | "current",
 *       "model": {
 *         "provider": "magpie",
 *         "id": "desktop/group/glm-flash",
 *         "thinking": "high"
 *       }
 *     }
 *   }
 *
 * Any missing file, broken JSON, or invalid field degrades safely to defaults
 * while recording human-readable warnings.
 */

import { EXTENSIONS_SETTINGS_FILE, loadExtensionSection } from "../extension-settings/settings.ts";

const GOAL_PLAN_SETTINGS_KEY = "goal-plan";
const SECTION_LABEL = `${EXTENSIONS_SETTINGS_FILE} (${GOAL_PLAN_SETTINGS_KEY})`;

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type GoalPlanThinkingLevel = (typeof THINKING_LEVELS)[number];

export type NewSessionMode = "preset" | "current";

export interface SessionModelOverride {
	provider?: string;
	model?: string;
	thinkingLevel?: GoalPlanThinkingLevel;
}

export interface GoalPlanSettings {
	/** Which new-session option is listed first when a preset is configured. */
	newSessionMode: NewSessionMode;
	/** Configured preset for new-session execution, or undefined when none is set. */
	newSessionPreset?: SessionModelOverride;
	/** Non-fatal configuration problems worth surfacing to the user. */
	warnings: string[];
}

export type ConfirmChoiceId = "keep-context" | "clear-preset" | "clear-current" | "keep-drafting";

function defaultGoalPlanSettings(): GoalPlanSettings {
	return { newSessionMode: "preset", warnings: [] };
}

export function isThinkingLevel(value: unknown): value is GoalPlanThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function isSessionModelOverride(value: unknown): value is SessionModelOverride {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const raw = value as Record<string, unknown>;
	const hasProvider = raw.provider !== undefined;
	const hasModel = raw.model !== undefined;
	if (hasProvider !== hasModel) return false;
	if (hasProvider && (typeof raw.provider !== "string" || raw.provider.trim() === "")) return false;
	if (hasModel && (typeof raw.model !== "string" || raw.model.trim() === "")) return false;
	if (raw.thinkingLevel !== undefined && !isThinkingLevel(raw.thinkingLevel)) return false;
	return hasProvider || raw.thinkingLevel !== undefined;
}

function readString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeGoalPlanSettings(value: unknown): GoalPlanSettings {
	if (value === undefined || value === null) return defaultGoalPlanSettings();
	if (!isPlainObject(value)) {
		return {
			newSessionMode: "preset",
			warnings: [`${SECTION_LABEL} must be a JSON object; ignoring it.`],
		};
	}

	const warnings: string[] = [];

	const legacyKeys = ["newSession", "provider", "id", "thinking", "thinkingLevel", "thinking_level"].filter(
		(key) => value[key] !== undefined && value[key] !== null,
	);
	if (legacyKeys.length > 0) {
		warnings.push(
			`${SECTION_LABEL}: unsupported legacy key(s) (${legacyKeys.join(", ")}) ignored; use "mode" and "model: { provider, id, thinking }".`,
		);
	}

	let newSessionMode: NewSessionMode = "preset";
	if (value.mode !== undefined && value.mode !== null) {
		if (value.mode === "preset" || value.mode === "current") {
			newSessionMode = value.mode;
		} else {
			warnings.push(`${SECTION_LABEL}: invalid mode "${String(value.mode)}" (expected "preset" or "current").`);
		}
	}

	const preset: SessionModelOverride = {};
	if (value.model !== undefined && value.model !== null) {
		if (!isPlainObject(value.model)) {
			warnings.push(`${SECTION_LABEL}: "model" must be a JSON object.`);
		} else {
			const rawModel = value.model;
			const provider = readString(rawModel.provider);
			const id = readString(rawModel.id);
			const providerProvided = rawModel.provider !== undefined && rawModel.provider !== null && rawModel.provider !== "";
			const idProvided = rawModel.id !== undefined && rawModel.id !== null && rawModel.id !== "";
			const thinkingProvided = rawModel.thinking !== undefined && rawModel.thinking !== null && rawModel.thinking !== "";

			if (provider && id) {
				preset.provider = provider;
				preset.model = id;
			} else if (providerProvided || idProvided || !thinkingProvided) {
				warnings.push(`${SECTION_LABEL}: both "model.provider" and "model.id" must be non-empty strings to override the model.`);
			}

			if (thinkingProvided) {
				if (isThinkingLevel(rawModel.thinking)) {
					preset.thinkingLevel = rawModel.thinking;
				} else {
					warnings.push(
						`${SECTION_LABEL}: invalid model.thinking "${String(rawModel.thinking)}" (allowed: ${THINKING_LEVELS.join(", ")}).`,
					);
				}
			}
		}
	}

	const hasPreset = preset.provider !== undefined || preset.thinkingLevel !== undefined;
	return {
		newSessionMode,
		...(hasPreset ? { newSessionPreset: preset } : {}),
		warnings,
	};
}

export function loadGoalPlanSettings(agentDir: string): GoalPlanSettings {
	const { section, warnings } = loadExtensionSection(agentDir, GOAL_PLAN_SETTINGS_KEY);
	const normalized = normalizeGoalPlanSettings(section);
	return warnings.length > 0
		? { ...normalized, warnings: [...warnings, ...normalized.warnings] }
		: normalized;
}

function formatSessionOverride(override: SessionModelOverride): string {
	const parts: string[] = [];
	if (override.provider && override.model) parts.push(`${override.provider}/${override.model}`);
	if (override.thinkingLevel) parts.push(`thinking: ${override.thinkingLevel}`);
	return parts.join(", ");
}

export function buildConfirmChoices(
	settings: GoalPlanSettings,
	canClearContext: boolean,
): Array<{ id: ConfirmChoiceId; label: string }> {
	const keepContext: { id: ConfirmChoiceId; label: string } = {
		id: "keep-context",
		label: "Yes, implement in this session",
	};
	const keepDrafting: { id: ConfirmChoiceId; label: string } = {
		id: "keep-drafting",
		label: "Keep drafting",
	};
	if (!canClearContext) return [keepContext, keepDrafting];

	const preset = settings.newSessionPreset;
	if (!preset) {
		return [
			keepContext,
			{ id: "clear-current", label: "Yes, clear context and implement" },
			keepDrafting,
		];
	}

	const clearPreset: { id: ConfirmChoiceId; label: string } = {
		id: "clear-preset",
		label: `Yes, clear context and implement (${formatSessionOverride(preset)})`,
	};
	const clearCurrent: { id: ConfirmChoiceId; label: string } = {
		id: "clear-current",
		label: "Yes, clear context and implement (follow current session)",
	};
	const ordered = settings.newSessionMode === "current"
		? [clearCurrent, clearPreset]
		: [clearPreset, clearCurrent];
	return [keepContext, ...ordered, keepDrafting];
}

/**
 * Merge a preset (which may set only model or only thinkingLevel) with the
 * current session's model and thinking level so unspecified fields follow
 * the current session rather than reverting to global defaults.
 */
export function resolveNewSessionOverride(
	preset: SessionModelOverride | undefined,
	current: SessionModelOverride | undefined,
): SessionModelOverride | undefined {
	const modelPair =
		preset?.provider && preset?.model
			? { provider: preset.provider, model: preset.model }
			: current?.provider && current?.model
				? { provider: current.provider, model: current.model }
				: undefined;
	const thinkingLevel = preset?.thinkingLevel ?? current?.thinkingLevel;
	const merged: SessionModelOverride = {
		...(modelPair ?? {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
	return merged.provider || merged.thinkingLevel ? merged : undefined;
}
