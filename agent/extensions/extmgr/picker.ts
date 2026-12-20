/**
 * Pure picker rendering (visual language per ADR-0003: pi-footer's
 * widget-list — rounded border frame, `•Title` + dim subtitle, dim keymap
 * hint, colored on/off markers with dim detail tails, selected row picked
 * out with the theme's selection colors). Rendering is a pure function of a
 * `PickerView` snapshot; all interaction state and the cursor live in
 * picker-session.ts.
 *
 * Manages npm package extensions only (ADR-0002); standalone extensions
 * surface solely as the dim `+N standalone hidden` count line.
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import type { LoadedEntry } from "./native.ts";

const DEFAULT_TERMINAL_ROWS = 24;
/** Vertical chrome rows outside the scrollable list (borders, header, status). */
const CHROME_ROWS = 16;

/**
 * Color seam for the picker. The runtime `Theme` satisfies this
 * structurally; the identity default keeps headless renders plain text.
 */
export interface PickerTheme {
	fg(color: "accent" | "border" | "dim" | "success" | "warning", text: string): string;
	bg(color: "selectedBg", text: string): string;
	bold(text: string): string;
}

const identityTheme: PickerTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
};

/** Canonical order for package extensions: sorted by source, with the
 * conventional index entry leading its package, then relPath / name. */
export function orderEntries(entries: LoadedEntry[]): LoadedEntry[] {
	return [...entries].sort((a, b) => {
		const sourceOrder = (a.packageSource ?? "").localeCompare(b.packageSource ?? "");
		if (sourceOrder !== 0) return sourceOrder;
		const isIndex = (e: LoadedEntry) => (e.name === "index.ts" || e.name === "index.js" ? 0 : 1);
		const indexOrder = isIndex(a) - isIndex(b);
		if (indexOrder !== 0) return indexOrder;
		const relOrder = (a.relPath ?? "").localeCompare(b.relPath ?? "");
		return relOrder || a.name.localeCompare(b.name);
	});
}

/** Package row display name: index entries show the package name (`npm:`
 * prefix stripped); multi-file package rows show `pkg/file`. */
function rowName(e: LoadedEntry): string {
	const source = e.packageSource?.replace(/^npm:/, "");
	if (!source) return e.name;
	return e.name === "index.ts" || e.name === "index.js" ? source : `${source}/${e.name}`;
}

/** The complete projection the session renders: package rows (sorted here),
 * cursor position within the ordered list, and status facts. */
export interface PickerView {
	rows: LoadedEntry[];
	/** Index into the ordered `rows`; clamped to the list at render time. */
	cursorIndex: number;
	tier: "global" | "project";
	pendingCount: number;
	hiddenStandaloneCount: number;
	/** Shown in the status line whenever non-empty. */
	filterText: string;
	/** Available terminal height in rows; visible list size is derived here. */
	terminalRows?: number;
}

export function renderPickerView(view: PickerView, width: number, theme: PickerTheme = identityTheme): string[] {
	const t = theme;
	const inner = Math.max(1, width - 2);
	const maxVisible = Math.max(1, (view.terminalRows ?? DEFAULT_TERMINAL_ROWS) - CHROME_ROWS);
	// One framed line: borders outside, content truncated/padded to inner.
	const line = (content: string) =>
		t.fg("border", "│") + truncateToWidth(content, inner, "…", true) + t.fg("border", "│");

	const title = " Extensions ";
	const top =
		t.fg("border", "╭──") +
		t.fg("accent", t.bold(title)) +
		t.fg("border", "─".repeat(Math.max(1, inner - 2 - title.length))) +
		t.fg("border", "╮");

	const lines = [top];
	lines.push(line(t.fg("success", "•Manage Extensions") + " " + t.fg("dim", "toggle loading per write tier")));
	lines.push(line(t.fg("dim", "j/k move · enter toggle · tab tier · / filter · a apply · q close")));

	const ordered = orderEntries(view.rows);
	const packageCount = new Set(ordered.map((e) => e.packageSource).filter(Boolean)).size;
	const counts =
		`${ordered.length} file(s) in ${packageCount} package(s)` +
		(view.hiddenStandaloneCount > 0 ? ` · +${view.hiddenStandaloneCount} standalone hidden` : "");
	lines.push(line(t.fg("dim", counts)));
	lines.push(line(""));

	const cursor = Math.max(0, Math.min(view.cursorIndex, Math.max(0, ordered.length - 1)));
	const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), ordered.length - maxVisible));
	const end = Math.min(start + maxVisible, ordered.length);
	for (let i = start; i < end; i++) {
		lines.push(line(renderRow(ordered[i]!, i === cursor, view.tier, t)));
	}
	if (start > 0 || end < ordered.length) {
		lines.push(line(t.fg("dim", `Showing ${start + 1}-${end} of ${ordered.length}`)));
	}
	if (ordered.length === 0) lines.push(line(t.fg("dim", "(no matching extensions)")));
	lines.push(line(""));

	let status = t.fg("dim", `write tier: ${view.tier}`);
	if (view.pendingCount > 0) status += t.fg("warning", ` · ${view.pendingCount} pending (a apply)`);
	if (view.filterText) status += t.fg("dim", ` · filter: ${view.filterText}`);
	lines.push(line(status));

	lines.push(t.fg("border", `╰${"─".repeat(inner)}╯`));
	return lines;
}

function renderRow(e: LoadedEntry, selected: boolean, tier: "global" | "project", t: PickerTheme): string {
	// Marker: the active write tier's state — the thing Enter will change.
	const state = tier === "global" ? e.states.global : e.states.project;
	const marker =
		state === "on" ? t.fg("success", "on ") : state === "off" ? t.fg("dim", "off") : t.fg("dim", "-");
	const tierState = (v: string) => (v === "unmanaged" ? "-" : v);
	const parts = [
		`G:${tierState(e.states.global)} P:${tierState(e.states.project)}`,
		e.loaded ? "loaded" : "not loaded",
	];
	const text = `${marker} ${rowName(e)} ${t.fg("dim", parts.join(" · "))}`;
	return selected ? t.bg("selectedBg", t.fg("accent", `› ${text}`)) : `  ${text}`;
}
