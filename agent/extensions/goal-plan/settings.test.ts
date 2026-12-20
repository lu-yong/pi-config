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

test("parses unified nested model object shape inside newSession and flat section", () => {
	const nested = parseGoalPlanSettings(
		JSON.stringify({
			"goal-plan": {
				newSession: {
					mode: "current",
					model: {
						provider: "magpie",
						id: "desktop/group/glm-flash",
						thinking: "high",
					},
				},
			},
		}),
	);
	assert.equal(nested.newSessionMode, "current");
	assert.deepEqual(nested.newSessionPreset, {
		provider: "magpie",
		model: "desktop/group/glm-flash",
		thinkingLevel: "high",
	});
	assert.deepEqual(nested.warnings, []);

	const flat = parseGoalPlanSettings(
		JSON.stringify({
			"goal-plan": {
				model: {
					provider: "anthropic",
					id: "claude-sonnet-4",
				},
				thinking: "low",
			},
		}),
	);
	assert.equal(flat.newSessionMode, "preset");
	assert.deepEqual(flat.newSessionPreset, {
		provider: "anthropic",
		model: "claude-sonnet-4",
		thinkingLevel: "low",
	});
	assert.deepEqual(flat.warnings, []);
});

test("parses nested newSession preset with model, thinkingLevel, and mode", () => {
	const parsed = parseGoalPlanSettings(
		JSON.stringify({
			"goal-plan": {
				newSession: {
					mode: "current",
					provider: "magpie",
					model: "desktop/group/glm-flash",
					thinkingLevel: "high",
				},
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
			"goal-plan": {
				provider: "anthropic",
				id: "claude-sonnet-4",
				thinking_level: "medium",
			},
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
	const parsed = parseGoalPlanSettings(JSON.stringify({ "goal-plan": { newSession: { thinking: "low" } } }));
	assert.deepEqual(parsed.newSessionPreset, { thinkingLevel: "low" });
	assert.equal(formatSessionOverride(parsed.newSessionPreset!), "thinking: low");
	assert.deepEqual(parsed.warnings, []);

	const nestedThinking = parseGoalPlanSettings(
		JSON.stringify({ "goal-plan": { newSession: { model: { thinking: "medium" } } } }),
	);
	assert.deepEqual(nestedThinking.newSessionPreset, { thinkingLevel: "medium" });
	assert.deepEqual(nestedThinking.warnings, []);
});

test("records warnings on invalid JSON, partial model, or bad thinking level without throwing", () => {
	const broken = parseGoalPlanSettings("{not-json");
	assert.equal(broken.newSessionPreset, undefined);
	assert.equal(broken.warnings.length, 1);
	assert.match(broken.warnings[0], /extensions-settings\.json/);

	const partial = parseGoalPlanSettings(
		JSON.stringify({
			"goal-plan": {
				newSession: {
					mode: "bogus",
					provider: "magpie",
					thinkingLevel: "ultra",
				},
			},
		}),
	);
	assert.equal(partial.newSessionMode, "preset");
	assert.equal(partial.newSessionPreset, undefined);
	assert.equal(partial.warnings.length, 3);

	const partialNested = parseGoalPlanSettings(
		JSON.stringify({
			"goal-plan": {
				newSession: {
					model: {
						provider: "magpie",
						thinking: "bad",
					},
				},
			},
		}),
	);
	assert.equal(partialNested.newSessionPreset, undefined);
	assert.equal(partialNested.warnings.length, 2);
	assert.match(partialNested.warnings[0], /model\.provider.*model\.id/);

	const emptyNested = parseGoalPlanSettings(JSON.stringify({ "goal-plan": { newSession: { model: {} } } }));
	assert.equal(emptyNested.newSessionPreset, undefined);
	assert.equal(emptyNested.warnings.length, 1);
	assert.match(emptyNested.warnings[0], /model\.provider.*model\.id/);

	const blankNested = parseGoalPlanSettings(
		JSON.stringify({ "goal-plan": { newSession: { model: { provider: "  ", id: "  " } } } }),
	);
	assert.equal(blankNested.newSessionPreset, undefined);
	assert.equal(blankNested.warnings.length, 1);
	assert.match(blankNested.warnings[0], /model\.provider.*model\.id/);

	for (const badModel of [[], 123]) {
		const res = parseGoalPlanSettings(JSON.stringify({ "goal-plan": { newSession: { model: badModel } } }));
		assert.equal(res.newSessionPreset, undefined);
		assert.equal(res.warnings.length, 1);
	}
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

test("rejects non-object root, non-object section, non-object newSession, and whitespace-only fields", () => {
	assert.equal(parseGoalPlanSettings("[]").warnings.length, 1);
	assert.equal(parseGoalPlanSettings('"hello"').warnings.length, 1);
	assert.equal(parseGoalPlanSettings(JSON.stringify({ "goal-plan": "bad" })).warnings.length, 1);
	assert.equal(parseGoalPlanSettings(JSON.stringify({ "goal-plan": { newSession: "bad" } })).warnings.length, 1);
	const blank = parseGoalPlanSettings(JSON.stringify({ "goal-plan": { newSession: { provider: "  ", model: "  " } } }));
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
