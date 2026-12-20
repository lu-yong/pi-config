import { describe, expect, it } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { orderEntries, renderPickerView, type PickerView } from "../picker.ts";
import type { LoadedEntry } from "../native.ts";

/** Render seam: `renderPickerView(view, width)` — pure projection over
 * package rows only (ADR-0002), styled via PickerTheme (ADR-0003). */

const entries: LoadedEntry[] = [
	{
		id: "/home/u/.pi/agent/npm/node_modules/pi-open-tui/extensions/tui.ts",
		name: "tui.ts",
		kind: "package",
		packageSource: "npm:pi-open-tui",
		relPath: "extensions/tui.ts",
		tier: "global",
		states: { global: "off", project: "unmanaged", effective: "off" },
		loaded: false,
	},
	{
		id: "/home/u/.pi/agent/npm/node_modules/pi-helper/extensions/helper.ts",
		name: "helper.ts",
		kind: "package",
		packageSource: "npm:pi-helper",
		relPath: "extensions/helper.ts",
		tier: "project",
		states: { global: "unmanaged", project: "on", effective: "on" },
		loaded: true,
	},
];

function view(rows: LoadedEntry[], overrides: Partial<PickerView> = {}): PickerView {
	return {
		rows,
		cursorIndex: 0,
		tier: "global",
		pendingCount: 0,
		hiddenStandaloneCount: 0,
		filterText: "",
		terminalRows: 26,
		...overrides,
	};
}

describe("renderPickerView", () => {
	it("renders the pi-footer style merged state view and sorts unsorted rows internally", () => {
		// Pass unsorted rows (pi-open-tui before pi-helper) directly to verify
		// renderPickerView owns canonical ordering.
		const text = renderPickerView(view(entries, { hiddenStandaloneCount: 1 }), 100).join("\n");

		// Framed layout: border box, title row, dim hint, count line.
		expect(text).toContain("╭──");
		expect(text).toContain("•Manage Extensions");
		expect(text).toContain("j/k move");
		expect(text).toContain("2 file(s) in 2 package(s) · +1 standalone hidden");

		// Both package rows render in sorted order with tier states and loaded detail.
		const helperIdx = text.indexOf("pi-helper/helper.ts");
		const tuiIdx = text.indexOf("pi-open-tui/tui.ts");
		expect(helperIdx).toBeGreaterThan(-1);
		expect(tuiIdx).toBeGreaterThan(helperIdx);
		expect(text).toContain("G:off P:-");
		expect(text).toContain("G:- P:on");

		// The globally disabled package extension shows its states.
		const tuiRow = text.split("\n").find((l) => l.includes("tui.ts"))!;
		expect(tuiRow).toContain("off");
		expect(tuiRow).toContain("not loaded");

		// The loaded entry shows the live marker text.
		const helperRow = text.split("\n").find((l) => l.includes("helper.ts"))!;
		expect(helperRow).toContain("loaded");

		// Status line carries the write tier.
		expect(text).toContain("write tier: global");
	});

	it("renders package names instead of index.ts entry files and pkg/file for siblings", () => {
		const pkgEntries: LoadedEntry[] = [
			{
				id: "/home/u/.pi/agent/npm/node_modules/pi-open-tui/extensions/tui.ts",
				name: "tui.ts",
				kind: "package",
				packageSource: "npm:pi-open-tui",
				relPath: "extensions/tui.ts",
				tier: "global",
				states: { global: "on", project: "unmanaged", effective: "on" },
				loaded: false,
			},
			{
				id: "/home/u/.pi/agent/npm/node_modules/pi-open-tui/extensions/index.ts",
				name: "index.ts",
				kind: "package",
				packageSource: "npm:pi-open-tui",
				relPath: "extensions/index.ts",
				tier: "global",
				states: { global: "on", project: "unmanaged", effective: "on" },
				loaded: true,
			},
		];
		const lines = renderPickerView(view(pkgEntries), 100);

		// The conventional entry filename never appears.
		expect(lines.join("\n")).not.toContain("index.ts");

		// Index entry leads its package and displays the stripped package name.
		const selectedRow = lines.find((l) => l.includes("› "))!;
		expect(selectedRow).toContain("pi-open-tui");
		expect(selectedRow).not.toContain("pi-open-tui/");

		// Sibling file shows pkg/file.
		const siblingRow = lines.find((l) => l.includes("tui.ts"))!;
		expect(siblingRow).toContain("pi-open-tui/tui.ts");
	});

	it("fits compact rows to narrow terminals and scrolls based on terminalRows", () => {
		const many: LoadedEntry[] = Array.from({ length: 12 }, (_, i) => ({
			...entries[1]!,
			id: `/home/u/.pi/agent/npm/node_modules/pkg-${String(i).padStart(2, "0")}/extensions/index.ts`,
			name: "index.ts",
			packageSource: `npm:pkg-${String(i).padStart(2, "0")}`,
			relPath: "extensions/index.ts",
		}));
		// terminalRows 20 -> 4 visible rows after 16 chrome rows.
		const lines = renderPickerView(view(many, { terminalRows: 20, cursorIndex: 8 }), 48);
		const listRows = lines.filter((line) => line.includes("pkg-"));
		expect(listRows.every((line) => visibleWidth(line) <= 48)).toBe(true);
		expect(lines.join("\n")).toContain("Showing 7-10 of 12");
		expect(lines.some((line) => line.includes("›") && line.includes("pkg-08"))).toBe(true);
		expect(lines.some((line) => line.includes("pkg-00"))).toBe(false);
		expect(renderPickerView(view(many, { terminalRows: 20, cursorIndex: 8 }), 18).every((line) => visibleWidth(line) <= 18)).toBe(true);
	});

	it("shows pending, filter, and empty-list facts in the status area", () => {
		const pending = renderPickerView(view(entries, { pendingCount: 2 }), 100).join("\n");
		expect(pending).toContain("2 pending (a apply)");

		const filtered = renderPickerView(view([entries[0]!], { filterText: "tui" }), 100).join("\n");
		expect(filtered).toContain("filter: tui");

		const empty = renderPickerView(view([], { filterText: "zzz" }), 100).join("\n");
		expect(empty).toContain("(no matching extensions)");
	});

	it("orders duplicate package paths consistently", () => {
		const duplicate = { ...entries[0]!, id: `${entries[0]!.id}-copy` };
		expect(orderEntries([duplicate, entries[0]!]).map((entry) => entry.id)).toEqual([
			duplicate.id,
			entries[0]!.id,
		]);
	});

	it("applies the injected PickerTheme seam (ADR-0003)", () => {
		const calls: string[] = [];
		const theme = {
			fg: (color: string, text: string) => {
				calls.push(`fg:${color}`);
				return `<${color}>${text}</${color}>`;
			},
			bg: (color: string, text: string) => {
				calls.push(`bg:${color}`);
				return `[${color}]${text}[/${color}]`;
			},
			bold: (text: string) => {
				calls.push("bold");
				return `**${text}**`;
			},
		};
		const lines = renderPickerView(view(entries, { pendingCount: 1 }), 100, theme);
		expect(lines.join("\n")).toContain("[selectedBg]");
		expect(lines.join("\n")).toContain("** Extensions **");
		for (const token of ["fg:accent", "fg:border", "fg:dim", "fg:success", "fg:warning", "bg:selectedBg", "bold"]) {
			expect(calls).toContain(token);
		}
	});
});
