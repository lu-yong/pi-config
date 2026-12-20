import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
	defaultQnaSettings,
	loadQnaSettings,
	normalizeQnaSection,
	resolveExtractionTarget,
	type QnaSettings,
} from "./settings.ts";

interface FakeModel {
	provider: string;
	id: string;
}

const MAIN: FakeModel = { provider: "jucode", id: "gpt-5.6-luna" };
const CHEAP: FakeModel = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeAgentDir(rawContent?: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qna-settings-"));
	tempDirs.push(dir);
	if (rawContent !== undefined) {
		fs.writeFileSync(path.join(dir, "extensions-settings.json"), rawContent, "utf8");
	}
	return dir;
}

function resolve(
	settings: QnaSettings,
	options: {
		find?: FakeModel | undefined;
		hasConfiguredAuth?: boolean;
		resolveAuth?: (model: FakeModel) => Promise<boolean>;
	} = {},
) {
	return resolveExtractionTarget<FakeModel>({
		settings,
		mainModel: MAIN,
		find: () => ("find" in options ? options.find : CHEAP),
		hasConfiguredAuth: () => options.hasConfiguredAuth !== false,
		resolveAuth: options.resolveAuth ?? (async () => true),
	});
}

function settingsFor(model: unknown): QnaSettings {
	return normalizeQnaSection({ model });
}

// ---- loadQnaSettings ----

test("autoExtract defaults to enabled when file or section is missing", () => {
	assert.equal(defaultQnaSettings().autoExtract, true);
	assert.deepEqual(loadQnaSettings(makeAgentDir()), defaultQnaSettings());
	assert.deepEqual(loadQnaSettings(makeAgentDir("{}")), defaultQnaSettings());
	assert.deepEqual(loadQnaSettings(makeAgentDir('{"qna":{}}')), defaultQnaSettings());
});

test("autoExtract can be switched off and non-boolean values fall back to default", () => {
	assert.equal(loadQnaSettings(makeAgentDir('{"qna":{"autoExtract":false}}')).autoExtract, false);
	assert.equal(loadQnaSettings(makeAgentDir('{"qna":{"autoExtract":true}}')).autoExtract, true);
	for (const raw of ['{"qna":{"autoExtract":"false"}}', '{"qna":{"autoExtract":0}}', '{"qna":{"autoExtract":null}}']) {
		assert.equal(loadQnaSettings(makeAgentDir(raw)).autoExtract, true, raw);
	}
});

test("a broken settings file degrades to defaults without throwing", () => {
	for (const raw of ["", "   ", "not json", "{", '{"qna":', '{"qna":"on"}', '{"qna":[1,2]}', "[]", '"text"', "null"]) {
		assert.deepEqual(loadQnaSettings(makeAgentDir(raw)), defaultQnaSettings(), JSON.stringify(raw));
	}
});

test("normalizeQnaSection distinguishes absent model from invalid model and flags invalid thinking", () => {
	assert.equal(normalizeQnaSection({}).modelConfigured, false);
	assert.equal(normalizeQnaSection({ model: null }).modelConfigured, false);
	assert.equal(normalizeQnaSection({ model: "glm" }).modelConfigured, true);
	assert.equal(normalizeQnaSection({ model: "glm" }).model, null);

	assert.deepEqual(
		normalizeQnaSection({ model: { provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "low" } }).model,
		{ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "low", invalidThinking: false },
	);
	assert.deepEqual(
		normalizeQnaSection({ model: { provider: "openrouter", id: "glm", thinking: "ultra" } }).model,
		{ provider: "openrouter", id: "glm", thinking: null, invalidThinking: true },
	);
});

// ---- resolveExtractionTarget (sync + async fallback) ----

test("an unconfigured extraction model silently uses the main model", async () => {
	const resolved = await resolve(defaultQnaSettings());
	assert.deepEqual(resolved, { ok: true, model: MAIN, thinking: undefined, notices: [] });
});

test("a configured extraction model is used with its thinking level", async () => {
	const resolved = await resolve(settingsFor({ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "low" }));
	assert.deepEqual(resolved, { ok: true, model: CHEAP, thinking: "low", notices: [] });
});

test("an incomplete or mistyped model config falls back and warns", async () => {
	for (const raw of ["glm", 42, {}, { provider: "openrouter" }, { id: "glm" }, { provider: 1, id: 2 }]) {
		const resolved = await resolve(settingsFor(raw));
		assert.equal(resolved.ok, true, JSON.stringify(raw));
		if (!resolved.ok) continue;
		assert.equal(resolved.model, MAIN, JSON.stringify(raw));
		assert.equal(resolved.thinking, undefined, JSON.stringify(raw));
		assert.equal(resolved.notices.length, 1, JSON.stringify(raw));
		assert.equal(resolved.notices[0]!.level, "warning");
		assert.match(resolved.notices[0]!.message, /配置不完整/, JSON.stringify(raw));
		assert.match(resolved.notices[0]!.message, new RegExp(MAIN.id));
	}
});

test("a model missing from the registry falls back to main and drops thinking", async () => {
	const resolved = await resolve(settingsFor({ provider: "openrouter", id: "nope", thinking: "max" }), { find: undefined });
	assert.equal(resolved.ok, true);
	if (!resolved.ok) return;
	assert.equal(resolved.model, MAIN);
	assert.equal(resolved.thinking, undefined);
	assert.equal(resolved.notices.length, 1);
	assert.equal(resolved.notices[0]!.level, "warning");
	assert.match(resolved.notices[0]!.message, /不在可用模型目录里/);
	assert.match(resolved.notices[0]!.message, /openrouter\/nope/);
});

test("a model without configured auth falls back to main and drops thinking", async () => {
	const resolved = await resolve(settingsFor({ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "max" }), {
		hasConfiguredAuth: false,
	});
	assert.equal(resolved.ok, true);
	if (!resolved.ok) return;
	assert.equal(resolved.model, MAIN);
	assert.equal(resolved.thinking, undefined);
	assert.equal(resolved.notices.length, 1);
	assert.equal(resolved.notices[0]!.level, "warning");
	assert.match(resolved.notices[0]!.message, /没有可用的 API key/);
});

test("async auth failure or throw on cheap model falls back to main and drops thinking", async () => {
	for (const resolveAuth of [
		async (model: FakeModel) => model === MAIN,
		async (model: FakeModel) => {
			if (model === CHEAP) throw new Error("expired oauth");
			return true;
		},
	]) {
		const resolved = await resolve(settingsFor({ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "high" }), {
			resolveAuth,
		});
		assert.equal(resolved.ok, true);
		if (!resolved.ok) continue;
		assert.equal(resolved.model, MAIN);
		assert.equal(resolved.thinking, undefined);
		assert.equal(resolved.notices.length, 1);
		assert.equal(resolved.notices[0]!.level, "warning");
		assert.match(resolved.notices[0]!.message, /抽取模型 openrouter\/z-ai\/glm-5\.3-flash 取不到 API key/);
	}
});

test("an invalid thinking level keeps the cheap model and warns", async () => {
	const resolved = await resolve(settingsFor({ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "ultra" }));
	assert.equal(resolved.ok, true);
	if (!resolved.ok) return;
	assert.equal(resolved.model, CHEAP);
	assert.equal(resolved.thinking, undefined);
	assert.equal(resolved.notices.length, 1);
	assert.equal(resolved.notices[0]!.level, "warning");
	assert.match(resolved.notices[0]!.message, /thinking 取值无效/);
});

test("main model auth failure or throw returns ok: false with an error notice", async () => {
	for (const resolveAuth of [
		async () => false,
		async () => {
			throw new Error("main auth boom");
		},
	]) {
		const resolved = await resolve(settingsFor({ provider: "openrouter", id: "z-ai/glm-5.3-flash", thinking: "ultra" }), {
			resolveAuth,
		});
		assert.equal(resolved.ok, false);
		if (resolved.ok) continue;
		assert.equal(resolved.notices.length, 3);
		assert.equal(resolved.notices[0]!.level, "warning");
		assert.match(resolved.notices[0]!.message, /thinking 取值无效/);
		assert.equal(resolved.notices[1]!.level, "warning");
		assert.match(resolved.notices[1]!.message, /取不到 API key/);
		assert.equal(resolved.notices[2]!.level, "error");
		assert.match(resolved.notices[2]!.message, new RegExp(`无法为主模型 ${MAIN.id} 取得 API key`));
	}
});

test("resolution never throws for any malformed settings shape", async () => {
	for (const raw of ["not json", "{", '{"qna":{"model":{"provider":[],"id":{}}}}', '{"qna":123}']) {
		await resolve(loadQnaSettings(makeAgentDir(raw)));
	}
});
