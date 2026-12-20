import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { EXTENSIONS_SETTINGS_FILE, extractExtensionSection, loadExtensionSection } from "./settings.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-settings-test-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

test("missing or blank raw JSON returns undefined section with no warnings", () => {
	assert.deepEqual(extractExtensionSection(undefined, "qna"), { section: undefined, warnings: [] });
	assert.deepEqual(extractExtensionSection("", "qna"), { section: undefined, warnings: [] });
	assert.deepEqual(extractExtensionSection("   \n\t ", "qna"), { section: undefined, warnings: [] });
});

test("extracts requested section and ignores absent keys without warnings", () => {
	const raw = JSON.stringify({
		qna: { autoExtract: false },
		"goal-plan": { newSession: { mode: "current" } },
	});
	assert.deepEqual(extractExtensionSection(raw, "qna"), {
		section: { autoExtract: false },
		warnings: [],
	});
	assert.deepEqual(extractExtensionSection(raw, "goal-plan"), {
		section: { newSession: { mode: "current" } },
		warnings: [],
	});
	assert.deepEqual(extractExtensionSection(raw, "missing"), {
		section: undefined,
		warnings: [],
	});
});

test("warns on invalid JSON or non-object roots", () => {
	const invalid = extractExtensionSection("{not-json", "qna");
	assert.equal(invalid.section, undefined);
	assert.equal(invalid.warnings.length, 1);
	assert.match(invalid.warnings[0], new RegExp(EXTENSIONS_SETTINGS_FILE));
	assert.match(invalid.warnings[0], /invalid JSON/);

	for (const raw of ["[]", "null", '"text"', "42", "true"]) {
		const res = extractExtensionSection(raw, "qna");
		assert.equal(res.section, undefined, raw);
		assert.equal(res.warnings.length, 1, raw);
		assert.match(res.warnings[0], /must be a JSON object/, raw);
	}
});

test("loadExtensionSection handles missing file, valid file, and unreadable path", () => {
	const dir = makeTempDir();
	assert.deepEqual(loadExtensionSection(dir, "qna"), { section: undefined, warnings: [] });

	fs.writeFileSync(
		path.join(dir, EXTENSIONS_SETTINGS_FILE),
		JSON.stringify({ qna: { autoExtract: false } }),
	);
	assert.deepEqual(loadExtensionSection(dir, "qna"), {
		section: { autoExtract: false },
		warnings: [],
	});

	// Make the settings path a directory so readFileSync fails with EISDIR (not ENOENT)
	const badDir = makeTempDir();
	fs.mkdirSync(path.join(badDir, EXTENSIONS_SETTINGS_FILE));
	const res = loadExtensionSection(badDir, "qna");
	assert.equal(res.section, undefined);
	assert.equal(res.warnings.length, 1);
	assert.match(res.warnings[0], /Could not read extensions-settings\.json/);
});
