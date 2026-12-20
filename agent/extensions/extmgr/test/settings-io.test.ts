import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import type { ExtensionEntry, Tier } from "../native.ts";
import { persistToggle, SettingsIoError } from "../toggle.ts";

/** Write-path integration tests over real temp dirs and real proper-lockfile. */

let agentDir: string;
let cwd: string;

function globalSettingsPath(): string {
	return join(agentDir, "settings.json");
}

function writeGlobalSettings(doc: unknown): void {
	writeFileSync(globalSettingsPath(), JSON.stringify(doc, null, "\t"), "utf-8");
}

function readGlobalSettings(): Record<string, unknown> {
	return JSON.parse(readFileSync(globalSettingsPath(), "utf-8"));
}

function standaloneEntry(name: string, tier: Tier = "global"): ExtensionEntry {
	const baseDir = tier === "global" ? agentDir : join(cwd, ".pi");
	return {
		id: join(baseDir, "extensions", name),
		name,
		kind: "standalone",
		tier,
		states: {
			global: tier === "global" ? "on" : "unmanaged",
			project: tier === "project" ? "on" : "unmanaged",
			effective: "on",
		},
	};
}

function packageEntry(source: string, enabled = true): ExtensionEntry {
	return {
		id: join(agentDir, "npm/node_modules", source.replace(/^npm:/, "")),
		name: source.replace(/^npm:/, ""),
		kind: "package",
		packageSource: source,
		relPath: "extensions/index.ts",
		tier: "global",
		states: {
			global: enabled ? "on" : "off",
			project: "unmanaged",
			effective: enabled ? "on" : "off",
		},
	};
}

beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "extmgr-io-agent-"));
	cwd = mkdtempSync(join(tmpdir(), "extmgr-io-cwd-"));
	mkdirSync(join(agentDir, "extensions"), { recursive: true });
	writeFileSync(join(agentDir, "extensions", "qna.ts"), "export default () => {};");
});

afterEach(() => {
	rmSync(agentDir, { recursive: true, force: true });
	rmSync(cwd, { recursive: true, force: true });
});

describe("persistToggle", () => {
	it("disable standalone appends -pattern and preserves existing entries", async () => {
		writeGlobalSettings({
			theme: "tokyo-night",
			extensions: ["!other.ts"],
			packages: ["npm:pkg-a"],
			unknownFutureKey: { nested: [1, 2] },
		});

		const entry = standaloneEntry("qna.ts");
		const result = await persistToggle({
			env: { agentDir, cwd },
			entries: [entry],
			target: entry,
			action: "disable",
			scope: "global",
			trusted: true,
		});
		expect(result.ok).toBe(true);

		const doc = readGlobalSettings();
		// New pattern appended at the end; pre-existing entries unchanged, in order.
		expect(doc.extensions).toEqual(["!other.ts", "-extensions/qna.ts"]);
		expect(doc.theme).toBe("tokyo-night");
		expect(doc.packages).toEqual(["npm:pkg-a"]);
		expect(doc.unknownFutureKey).toEqual({ nested: [1, 2] });
	});

	it("whole-package disable writes object form", async () => {
		writeGlobalSettings({ packages: ["npm:other-pkg", "npm:pi-open-tui"] });

		const entry = packageEntry("npm:pi-open-tui", true);
		const result = await persistToggle({
			env: { agentDir, cwd },
			entries: [entry],
			target: entry,
			action: "disable",
			scope: "global",
			trusted: true,
		});
		expect(result.ok).toBe(true);

		const doc = readGlobalSettings();
		// Entry converted in place; unrelated package untouched; no skills/prompts
		// keys added (their loading stays declared by the package itself).
		expect(doc.packages).toEqual(["npm:other-pkg", { source: "npm:pi-open-tui", extensions: [] }]);
	});

	it("re-enable restores plain string entry and removes standalone disable pattern", async () => {
		writeGlobalSettings({
			packages: ["npm:other-pkg", { source: "npm:pi-open-tui", extensions: [] }],
			extensions: ["!keep-me.ts", "-extensions/qna.ts"],
		});

		const pkg = packageEntry("npm:pi-open-tui", false);
		const pkgResult = await persistToggle({
			env: { agentDir, cwd },
			entries: [pkg],
			target: pkg,
			action: "enable",
			scope: "global",
			trusted: true,
		});
		expect(pkgResult.ok).toBe(true);

		let doc = readGlobalSettings();
		expect(doc.packages).toEqual(["npm:other-pkg", "npm:pi-open-tui"]);

		// Standalone re-enable removes the extmgr-authored pattern only.
		const standalone = standaloneEntry("qna.ts");
		const standaloneResult = await persistToggle({
			env: { agentDir, cwd },
			entries: [standalone],
			target: standalone,
			action: "enable",
			scope: "global",
			trusted: true,
		});
		expect(standaloneResult.ok).toBe(true);

		doc = readGlobalSettings();
		expect(doc.extensions).toEqual(["!keep-me.ts"]);
	});

	it("concurrent writes serialize under lock", async () => {
		writeGlobalSettings({ theme: "keep", extensions: ["!keep-me.ts"] });

		// (a) An external writer holds the lock mid-write; our toggle must wait,
		// then apply on top of its change.
		const release = await lockfile.lock(join(agentDir, "settings.json"), { realpath: false });
		const externalWrite = (async () => {
			await new Promise((r) => setTimeout(r, 80));
			const raw = JSON.parse(readFileSync(globalSettingsPath(), "utf-8"));
			raw.defaultProvider = "someone-else";
			writeFileSync(globalSettingsPath(), JSON.stringify(raw, null, 2), "utf-8");
			await new Promise((r) => setTimeout(r, 40));
			await release();
		})();

		const qna = standaloneEntry("qna.ts");
		const other = standaloneEntry("other.ts");

		await Promise.all([
			externalWrite,
			persistToggle({ env: { agentDir, cwd }, entries: [qna], target: qna, action: "disable", scope: "global", trusted: true }),
			persistToggle({ env: { agentDir, cwd }, entries: [other], target: other, action: "disable", scope: "global", trusted: true }),
		]);

		const doc = readGlobalSettings();
		expect(doc.defaultProvider).toBe("someone-else");
		expect(doc.theme).toBe("keep");
		expect(doc.extensions).toHaveLength(3);
		expect((doc.extensions as string[])[0]).toBe("!keep-me.ts");
		expect(new Set((doc.extensions as string[]).slice(1))).toEqual(
			new Set(["-extensions/qna.ts", "-extensions/other.ts"]),
		);
	});

	for (const raw of ["{ not json", '"just a string"', "[1, 2]"]) {
		it(`malformed settings (${raw}) refuse the write and preserve the file byte-for-byte`, async () => {
			writeFileSync(globalSettingsPath(), raw, "utf-8");

			const qna = standaloneEntry("qna.ts");
			const error: SettingsIoError = await persistToggle({
				env: { agentDir, cwd },
				entries: [qna],
				target: qna,
				action: "disable",
				scope: "global",
				trusted: true,
			}).catch((e) => e);

			expect(error).toBeInstanceOf(SettingsIoError);
			expect(error.code).toBe("malformed-settings");
			expect(error.path).toBe(globalSettingsPath());
			expect(error.message).toContain(globalSettingsPath());
			expect(readFileSync(globalSettingsPath(), "utf-8")).toBe(raw);
		});
	}

	it("an unacquirable lock times out without touching the file", async () => {
		writeGlobalSettings({ theme: "keep" });

		const release = await lockfile.lock(globalSettingsPath(), { realpath: false });
		try {
			const qna = standaloneEntry("qna.ts");
			const error: SettingsIoError = await persistToggle({
				env: { agentDir, cwd },
				entries: [qna],
				target: qna,
				action: "disable",
				scope: "global",
				trusted: true,
			}).catch((e) => e);

			expect(error).toBeInstanceOf(SettingsIoError);
			expect(error.code).toBe("lock-timeout");
			expect(error.path).toBe(globalSettingsPath());
			expect(error.message).toMatch(/Could not acquire the settings lock/);
			expect(readGlobalSettings()).toEqual({ theme: "keep" });
		} finally {
			await release();
		}
	}, 15000);

	it("returns plan refusal without writing on untrusted project, and writes project delta when trusted", async () => {
		const pkg = packageEntry("npm:pi-open-tui", true);
		const refused = await persistToggle({
			env: { agentDir, cwd },
			entries: [pkg],
			target: pkg,
			action: "disable",
			scope: "project",
			trusted: false,
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.reason).toBe("untrusted-project");
		}
		expect(existsSync(join(cwd, ".pi", "settings.json"))).toBe(false);

		const written = await persistToggle({
			env: { agentDir, cwd },
			entries: [pkg],
			target: pkg,
			action: "disable",
			scope: "project",
			trusted: true,
		});
		expect(written).toEqual({ ok: true });
		const projectDoc = JSON.parse(readFileSync(join(cwd, ".pi", "settings.json"), "utf-8"));
		expect(projectDoc.packages).toEqual([
			{ source: "npm:pi-open-tui", autoload: false, extensions: ["-extensions/index.ts"] },
		]);
	});
});
