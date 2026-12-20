import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
	buildConfirmChoices,
	isSessionModelOverride,
	loadGoalPlanSettings,
	resolveNewSessionOverride,
} from "./settings.ts";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeSettingsFile(content?: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goal-plan-settings-"));
	tempDirs.push(dir);
	if (content !== undefined) {
		fs.writeFileSync(path.join(dir, "extensions-settings.json"), content, "utf8");
	}
	return dir;
}

test("missing or empty settings returns defaults without warnings", () => {
	const missingDir = writeSettingsFile();
	assert.deepEqual(loadGoalPlanSettings(missingDir), { newSessionMode: "preset", warnings: [] });

	const emptyDir = writeSettingsFile("   ");
	assert.deepEqual(loadGoalPlanSettings(emptyDir), { newSessionMode: "preset", warnings: [] });

	const absentSectionDir = writeSettingsFile(JSON.stringify({ qna: { autoExtract: false } }));
	assert.deepEqual(loadGoalPlanSettings(absentSectionDir), { newSessionMode: "preset", warnings: [] });
});

test("loads canonical goal-plan shape with mode and model object", () => {
	const dir = writeSettingsFile(
		JSON.stringify({
			"goal-plan": {
				mode: "current",
				model: {
					provider: "magpie",
					id: "desktop/group/glm-flash",
					thinking: "high",
				},
			},
		}),
	);
	assert.deepEqual(loadGoalPlanSettings(dir), {
		newSessionMode: "current",
		newSessionPreset: {
			provider: "magpie",
			model: "desktop/group/glm-flash",
			thinkingLevel: "high",
		},
		warnings: [],
	});
});

test("supports thinking-only preset without overriding model", () => {
	const dir = writeSettingsFile(
		JSON.stringify({
			"goal-plan": {
				model: {
					thinking: "low",
				},
			},
		}),
	);
	const settings = loadGoalPlanSettings(dir);
	assert.equal(settings.newSessionMode, "preset");
	assert.deepEqual(settings.newSessionPreset, { thinkingLevel: "low" });
	assert.deepEqual(settings.warnings, []);
	assert.deepEqual(buildConfirmChoices(settings, true), [
		{ id: "keep-context", label: "Yes, implement in this session" },
		{ id: "clear-preset", label: "Yes, clear context and implement (thinking: low)" },
		{ id: "clear-current", label: "Yes, clear context and implement (follow current session)" },
		{ id: "keep-drafting", label: "Keep drafting" },
	]);
});

test("records warnings on invalid JSON, non-object shapes, invalid mode, partial model, or bad thinking without throwing", () => {
	const broken = loadGoalPlanSettings(writeSettingsFile("{not-json"));
	assert.equal(broken.newSessionPreset, undefined);
	assert.equal(broken.warnings.length, 1);
	assert.match(broken.warnings[0], /extensions-settings\.json/);

	for (const raw of ["[]", '"hello"', JSON.stringify({ "goal-plan": "bad" }), JSON.stringify({ "goal-plan": [] })]) {
		const res = loadGoalPlanSettings(writeSettingsFile(raw));
		assert.equal(res.newSessionMode, "preset");
		assert.equal(res.newSessionPreset, undefined);
		assert.equal(res.warnings.length, 1);
	}

	const invalidFields = loadGoalPlanSettings(
		writeSettingsFile(
			JSON.stringify({
				"goal-plan": {
					mode: "bogus",
					model: {
						provider: "magpie",
						thinking: "ultra",
					},
				},
			}),
		),
	);
	assert.equal(invalidFields.newSessionMode, "preset");
	assert.equal(invalidFields.newSessionPreset, undefined);
	assert.equal(invalidFields.warnings.length, 3);
	assert.match(invalidFields.warnings[0], /invalid mode/);
	assert.match(invalidFields.warnings[1], /model\.provider.*model\.id/);
	assert.match(invalidFields.warnings[2], /invalid model\.thinking/);

	for (const badModel of [{}, { provider: "  ", id: "  " }, [], 123, "magpie/glm"]) {
		const res = loadGoalPlanSettings(writeSettingsFile(JSON.stringify({ "goal-plan": { model: badModel } })));
		assert.equal(res.newSessionPreset, undefined);
		assert.equal(res.warnings.length, 1);
	}

	const badThinkingOnly = loadGoalPlanSettings(
		writeSettingsFile(JSON.stringify({ "goal-plan": { model: { thinking: "bad" } } })),
	);
	assert.equal(badThinkingOnly.newSessionPreset, undefined);
	assert.equal(badThinkingOnly.warnings.length, 1);
	assert.match(badThinkingOnly.warnings[0], /invalid model\.thinking/);

	const legacy = loadGoalPlanSettings(
		writeSettingsFile(
			JSON.stringify({
				"goal-plan": {
					newSession: { provider: "magpie", model: "glm-flash" },
					thinking_level: "high",
				},
			}),
		),
	);
	assert.equal(legacy.newSessionPreset, undefined);
	assert.equal(legacy.warnings.length, 1);
	assert.match(legacy.warnings[0], /unsupported legacy key\(s\).*newSession.*thinking_level/);
});

test("buildConfirmChoices orders options by mode and omits clear choices when context cannot be cleared", () => {
	assert.deepEqual(buildConfirmChoices({ newSessionMode: "preset", warnings: [] }, true), [
		{ id: "keep-context", label: "Yes, implement in this session" },
		{ id: "clear-current", label: "Yes, clear context and implement" },
		{ id: "keep-drafting", label: "Keep drafting" },
	]);

	const withPreset = {
		newSessionMode: "current" as const,
		newSessionPreset: { provider: "magpie", model: "glm-flash", thinkingLevel: "high" as const },
		warnings: [],
	};
	assert.deepEqual(buildConfirmChoices(withPreset, true), [
		{ id: "keep-context", label: "Yes, implement in this session" },
		{ id: "clear-current", label: "Yes, clear context and implement (follow current session)" },
		{ id: "clear-preset", label: "Yes, clear context and implement (magpie/glm-flash, thinking: high)" },
		{ id: "keep-drafting", label: "Keep drafting" },
	]);

	assert.deepEqual(buildConfirmChoices(withPreset, false), [
		{ id: "keep-context", label: "Yes, implement in this session" },
		{ id: "keep-drafting", label: "Keep drafting" },
	]);
});

test("resolveNewSessionOverride merges preset fields over current session", () => {
	const current = { provider: "openai", model: "gpt-5", thinkingLevel: "medium" as const };
	assert.deepEqual(
		resolveNewSessionOverride({ provider: "magpie", model: "glm-flash" }, current),
		{ provider: "magpie", model: "glm-flash", thinkingLevel: "medium" },
	);
	assert.deepEqual(
		resolveNewSessionOverride({ thinkingLevel: "high" }, current),
		{ provider: "openai", model: "gpt-5", thinkingLevel: "high" },
	);
	// Partial provider-only preset must not mix with current.model
	assert.deepEqual(
		resolveNewSessionOverride({ provider: "magpie" }, current),
		current,
	);
	assert.deepEqual(resolveNewSessionOverride(undefined, current), current);
	assert.equal(resolveNewSessionOverride(undefined, undefined), undefined);
});

test("isSessionModelOverride validates persisted override payloads", () => {
	assert.equal(isSessionModelOverride({ provider: "a", model: "b", thinkingLevel: "low" }), true);
	assert.equal(isSessionModelOverride({ thinkingLevel: "off" }), true);
	assert.equal(isSessionModelOverride({ provider: "a" }), false);
	assert.equal(isSessionModelOverride({ provider: "a", model: "b", thinkingLevel: "bad" }), false);
	assert.equal(isSessionModelOverride({}), false);
});
