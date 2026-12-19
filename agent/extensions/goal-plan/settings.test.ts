import assert from "node:assert/strict";
import { test } from "node:test";

import {
	defaultGoalPlanSettings,
	formatSessionOverride,
	isSessionModelOverride,
	parseGoalPlanSettings,
	resolveNewSessionOverride,
} from "./settings.ts";

test("missing or empty settings returns defaults without warnings", () => {
	assert.deepEqual(parseGoalPlanSettings(undefined), defaultGoalPlanSettings());
	assert.deepEqual(parseGoalPlanSettings("   "), defaultGoalPlanSettings());
});

test("parses nested newSession preset with model, thinkingLevel, and mode", () => {
	const parsed = parseGoalPlanSettings(
		JSON.stringify({
			newSession: {
				mode: "current",
				provider: "magpie",
				model: "desktop/group/glm-flash",
				thinkingLevel: "high",
			},
		}),
	);
	assert.equal(parsed.newSessionMode, "current");
	assert.deepEqual(parsed.newSessionPreset, {
		provider: "magpie",
		model: "desktop/group/glm-flash",
		thinkingLevel: "high",
	});
	assert.deepEqual(parsed.warnings, []);
	assert.equal(formatSessionOverride(parsed.newSessionPreset!), "magpie/desktop/group/glm-flash, thinking: high");
});

test("accepts flat shape and snake_case aliases like pi-goal-x-settings.json", () => {
	const parsed = parseGoalPlanSettings(
		JSON.stringify({
			provider: "anthropic",
			id: "claude-sonnet-4",
			thinking_level: "medium",
		}),
	);
	assert.equal(parsed.newSessionMode, "preset");
	assert.deepEqual(parsed.newSessionPreset, {
		provider: "anthropic",
		model: "claude-sonnet-4",
		thinkingLevel: "medium",
	});
	assert.deepEqual(parsed.warnings, []);
});

test("supports thinking-only preset without overriding model", () => {
	const parsed = parseGoalPlanSettings(JSON.stringify({ newSession: { thinking: "low" } }));
	assert.deepEqual(parsed.newSessionPreset, { thinkingLevel: "low" });
	assert.equal(formatSessionOverride(parsed.newSessionPreset!), "thinking: low");
	assert.deepEqual(parsed.warnings, []);
});

test("records warnings on invalid JSON, partial model, or bad thinking level without throwing", () => {
	const broken = parseGoalPlanSettings("{not-json");
	assert.equal(broken.newSessionPreset, undefined);
	assert.equal(broken.warnings.length, 1);

	const partial = parseGoalPlanSettings(
		JSON.stringify({
			newSession: {
				mode: "bogus",
				provider: "magpie",
				thinkingLevel: "ultra",
			},
		}),
	);
	assert.equal(partial.newSessionMode, "preset");
	assert.equal(partial.newSessionPreset, undefined);
	assert.equal(partial.warnings.length, 3);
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

test("rejects non-object root, non-object newSession, and whitespace-only fields", () => {
	assert.equal(parseGoalPlanSettings("[]").warnings.length, 1);
	assert.equal(parseGoalPlanSettings('"hello"').warnings.length, 1);
	assert.equal(parseGoalPlanSettings(JSON.stringify({ newSession: "bad" })).warnings.length, 1);
	const blank = parseGoalPlanSettings(JSON.stringify({ newSession: { provider: "  ", model: "  " } }));
	assert.equal(blank.newSessionPreset, undefined);
	assert.equal(blank.warnings.length, 1);
});

test("isSessionModelOverride validates persisted override payloads", () => {
	assert.equal(isSessionModelOverride({ provider: "a", model: "b", thinkingLevel: "low" }), true);
	assert.equal(isSessionModelOverride({ thinkingLevel: "off" }), true);
	assert.equal(isSessionModelOverride({ provider: "a" }), false);
	assert.equal(isSessionModelOverride({ provider: "a", model: "b", thinkingLevel: "bad" }), false);
	assert.equal(isSessionModelOverride({}), false);
});
