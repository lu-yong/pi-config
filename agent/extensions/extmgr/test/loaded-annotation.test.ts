import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { annotateLoaded, loadSnapshot, type ExtensionEntry } from "../native.ts";

/** Read-path seam: live-source annotation and resilient loading. */

function entry(id: string): ExtensionEntry {
	return {
		id,
		name: id.slice(id.lastIndexOf("/") + 1),
		kind: "standalone",
		tier: "global",
		states: { global: "on", project: "unmanaged", effective: "on" },
	};
}

describe("annotateLoaded", () => {
	it("command-registering extension is marked loaded", () => {
		const entries = [entry("/home/u/.pi/agent/extensions/qna.ts"), entry("/home/u/.pi/agent/extensions/other.ts")];
		const sources = [
			// One command and one tool both registered by qna.ts; other.ts has nothing live.
			{ path: "/home/u/.pi/agent/extensions/qna.ts", source: "auto", scope: "user", origin: "top-level" },
			{ path: "/home/u/.pi/agent/extensions/qna.ts", source: "auto", scope: "user", origin: "top-level" },
		];

		const annotated = annotateLoaded(entries, sources);

		expect(annotated.find((e) => e.id.endsWith("qna.ts"))?.loaded).toBe(true);
		expect(annotated.find((e) => e.id.endsWith("other.ts"))?.loaded).toBe(false);
		// Pure merge: input entries are not mutated.
		expect(entries[0]).not.toHaveProperty("loaded");
	});
});

describe("loadSnapshot", () => {
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "extmgr-snap-agent-"));
		cwd = mkdtempSync(join(tmpdir(), "extmgr-snap-cwd-"));
		const pkgRoot = join(agentDir, "npm/node_modules/pkg-a");
		mkdirSync(join(pkgRoot, "ext"), { recursive: true });
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		writeFileSync(join(pkgRoot, "package.json"), JSON.stringify({ name: "pkg-a", version: "1.0.0", pi: { extensions: ["ext/a.ts"] } }));
		writeFileSync(join(pkgRoot, "ext/a.ts"), "export default () => {};");
		writeFileSync(join(agentDir, "extensions/solo.ts"), "export default () => {};");
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:pkg-a"] }));
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
		rmSync(cwd, { recursive: true, force: true });
	});

	it("a throwing live-source provider yields unannotated rows, not a failure", async () => {
		const snap = await loadSnapshot({ agentDir, cwd }, () => {
			throw new Error("pi api is gone");
		});
		expect(snap.packages).toHaveLength(1);
		expect(snap.packages[0]?.loaded).toBe(false);
		expect(snap.standaloneCount).toBe(1);
	});

	it("matchesStandalone checks hidden standalone names and rejects empty targets", async () => {
		const snap = await loadSnapshot({ agentDir, cwd });
		expect(snap.matchesStandalone("solo")).toBe(true);
		expect(snap.matchesStandalone("missing")).toBe(false);
		expect(snap.matchesStandalone("")).toBe(false);
	});
});
