/**
 * Configuration for goal-plan, read from `~/.pi/agent/goal-plan-settings.json`.
 *
 * Pure parsing lives here so tests can exercise every shape without touching
 * the filesystem. Any missing file, broken JSON, or invalid field degrades
 * safely to defaults while recording human-readable warnings.
 */

export const SETTINGS_FILE = "goal-plan-settings.json";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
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

export function defaultGoalPlanSettings(): GoalPlanSettings {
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

export function normalizeGoalPlanSettings(value: unknown): GoalPlanSettings {
	if (value === undefined || value === null) return defaultGoalPlanSettings();
	if (typeof value !== "object" || Array.isArray(value)) {
		return {
			newSessionMode: "preset",
			warnings: [`${SETTINGS_FILE} must be a JSON object; ignoring it.`],
		};
	}

	const root = value as Record<string, unknown>;
	const warnings: string[] = [];

	let section: Record<string, unknown> = root;
	if (root.newSession !== undefined) {
		if (root.newSession && typeof root.newSession === "object" && !Array.isArray(root.newSession)) {
			section = root.newSession as Record<string, unknown>;
		} else if (root.newSession !== null) {
			warnings.push(`${SETTINGS_FILE}: "newSession" must be an object; ignoring it.`);
			return { newSessionMode: "preset", warnings };
		}
	}

	let newSessionMode: NewSessionMode = "preset";
	if (section.mode !== undefined && section.mode !== null) {
		if (section.mode === "preset" || section.mode === "current") {
			newSessionMode = section.mode;
		} else {
			warnings.push(`${SETTINGS_FILE}: invalid mode "${String(section.mode)}" (expected "preset" or "current").`);
		}
	}

	const rawProvider = section.provider;
	const rawModel = section.model !== undefined ? section.model : section.id;
	const provider = readString(rawProvider);
	const model = readString(rawModel);

	const preset: SessionModelOverride = {};
	const providerProvided = rawProvider !== undefined && rawProvider !== null && rawProvider !== "";
	const modelProvided = rawModel !== undefined && rawModel !== null && rawModel !== "";
	if (provider && model) {
		preset.provider = provider;
		preset.model = model;
	} else if (providerProvided || modelProvided) {
		warnings.push(`${SETTINGS_FILE}: both "provider" and "model" must be non-empty strings to override the model.`);
	}

	const rawThinking =
		section.thinkingLevel !== undefined
			? section.thinkingLevel
			: section.thinking_level !== undefined
				? section.thinking_level
				: section.thinking;
	if (rawThinking !== undefined && rawThinking !== null && rawThinking !== "") {
		if (isThinkingLevel(rawThinking)) {
			preset.thinkingLevel = rawThinking;
		} else {
			warnings.push(
				`${SETTINGS_FILE}: invalid thinkingLevel "${String(rawThinking)}" (allowed: ${THINKING_LEVELS.join(", ")}).`,
			);
		}
	}

	const hasPreset = preset.provider !== undefined || preset.thinkingLevel !== undefined;
	return {
		newSessionMode,
		...(hasPreset ? { newSessionPreset: preset } : {}),
		warnings,
	};
}

export function parseGoalPlanSettings(rawJson: string | undefined): GoalPlanSettings {
	if (typeof rawJson !== "string" || rawJson.trim() === "") return defaultGoalPlanSettings();
	try {
		return normalizeGoalPlanSettings(JSON.parse(rawJson));
	} catch {
		return {
			newSessionMode: "preset",
			warnings: [`${SETTINGS_FILE} contains invalid JSON; using defaults.`],
		};
	}
}

export function formatSessionOverride(override: SessionModelOverride): string {
	const parts: string[] = [];
	if (override.provider && override.model) parts.push(`${override.provider}/${override.model}`);
	if (override.thinkingLevel) parts.push(`thinking: ${override.thinkingLevel}`);
	return parts.join(", ");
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
