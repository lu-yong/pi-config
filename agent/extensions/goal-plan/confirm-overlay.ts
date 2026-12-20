/**
 * Scrollable overlay dialog for confirming a proposed plan goal.
 *
 * In interactive TUI sessions this opens a centered overlay with a fixed
 * header, a scrollable wrapped body (keyboard + mouse wheel), and a fixed
 * choice list at the bottom so long goal contracts never get truncated or
 * push the actions off-screen. In non-TUI modes (such as RPC) it falls back
 * to `ctx.ui.select`.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Key,
	matchesKey,
	type OverlayOptions,
	truncateToWidth,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export interface ConfirmTheme {
	fg(color: "accent" | "border" | "dim" | "warning", text: string): string;
	bg(color: "selectedBg", text: string): string;
	bold(text: string): string;
}

const identityTheme: ConfirmTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
};

interface TuiLike {
	requestRender?(): void;
	terminal?: { rows?: number };
}

interface KeybindingsLike {
	matches(data: string, keybinding: string): boolean;
}

export interface ConfirmField {
	label: string;
	value: string;
}

export interface ConfirmChoice<T extends string = string> {
	id: T;
	/** Display label; must be unique across choices so non-TUI `select` fallback maps back unambiguously. */
	label: string;
}

export interface ConfirmGoalOptions<T extends string = string> {
	badge?: string;
	title: string;
	heading?: string;
	fields: readonly ConfirmField[];
	warnings?: readonly string[];
	choices: readonly ConfirmChoice<T>[];
	signal?: AbortSignal;
}

export interface ConfirmOverlayComponent extends Component {
	handleInput(data: string): void;
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
	dispose(): void;
}

const OVERLAY_OPTIONS: OverlayOptions = {
	anchor: "center",
	width: "84%",
	minWidth: 48,
	maxHeight: "82%",
	margin: 1,
};

const sanitizeNewlines = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

function pushWrapped(out: string[], styledLine: string, safeWidth: number): void {
	if (styledLine === "") {
		out.push("");
		return;
	}
	const wrapped = wrapTextWithAnsi(styledLine, safeWidth);
	if (wrapped.length === 0) out.push("");
	else out.push(...wrapped);
}

function wrapStructuredBody(
	options: Pick<ConfirmGoalOptions, "heading" | "fields" | "warnings">,
	width: number,
	theme: ConfirmTheme,
): string[] {
	const safeWidth = Math.max(1, width);
	const out: string[] = [];

	if (options.heading) {
		for (const line of sanitizeNewlines(options.heading).split("\n")) {
			pushWrapped(out, line === "" ? "" : theme.fg("accent", theme.bold(line)), safeWidth);
		}
	}

	for (const field of options.fields) {
		const valueLines = sanitizeNewlines(field.value).split("\n");
		const label = sanitizeNewlines(field.label).replace(/\n/g, " ");
		const firstLine = valueLines[0] ?? "";
		const styledFirst = firstLine === ""
			? theme.fg("accent", theme.bold(`${label}:`))
			: `${theme.fg("accent", theme.bold(`${label}:`))} ${firstLine}`;
		pushWrapped(out, styledFirst, safeWidth);
		for (let i = 1; i < valueLines.length; i++) {
			pushWrapped(out, valueLines[i], safeWidth);
		}
	}

	for (const warning of options.warnings ?? []) {
		if (out.length > 0) out.push("");
		for (const line of sanitizeNewlines(warning).split("\n")) {
			if (line === "") {
				out.push("");
			} else if (/^\s/.test(line)) {
				pushWrapped(out, line, safeWidth);
			} else {
				pushWrapped(out, theme.fg("warning", line), safeWidth);
			}
		}
	}

	return out.length > 0 ? out : [""];
}

function formatPlainBody(options: Pick<ConfirmGoalOptions, "heading" | "fields" | "warnings">): string {
	const mainLines = [
		...(options.heading ? [sanitizeNewlines(options.heading)] : []),
		...options.fields.map((field) => `${sanitizeNewlines(field.label).replace(/\n/g, " ")}: ${sanitizeNewlines(field.value)}`),
	];
	const blocks = mainLines.length > 0 ? [mainLines.join("\n")] : [];
	for (const warning of options.warnings ?? []) {
		blocks.push(sanitizeNewlines(warning));
	}
	return blocks.join("\n\n");
}

function asConfirmTheme(theme: unknown): ConfirmTheme {
	if (
		theme &&
		typeof theme === "object" &&
		typeof (theme as ConfirmTheme).fg === "function" &&
		typeof (theme as ConfirmTheme).bg === "function" &&
		typeof (theme as ConfirmTheme).bold === "function"
	) {
		return theme as ConfirmTheme;
	}
	return identityTheme;
}

export function createConfirmOverlayComponent<T extends string = string>(options: {
	badge?: string;
	title: string;
	heading?: string;
	fields: readonly ConfirmField[];
	warnings?: readonly string[];
	choices: readonly ConfirmChoice<T>[];
	tui?: TuiLike;
	theme?: ConfirmTheme;
	keybindings?: KeybindingsLike;
	signal?: AbortSignal;
	done: (choice: T | undefined) => void;
}): ConfirmOverlayComponent {
	const theme = options.theme ?? identityTheme;
	const choices = [...options.choices];
	let selectedIndex = 0;
	let scrollTop = 0;
	let closed = false;
	let lastViewportHeight = 10;
	let lastTotalLines = 1;
	let cachedWrap: { width: number; maxBodyHeight: number; lines: string[]; hasScrollbar: boolean } | undefined;

	const finish = (choice: T | undefined) => {
		if (closed) return;
		closed = true;
		options.signal?.removeEventListener("abort", onAbort);
		options.done(choice);
	};

	const onAbort = () => finish(undefined);
	if (options.signal) {
		if (options.signal.aborted) {
			queueMicrotask(onAbort);
		} else {
			options.signal.addEventListener("abort", onAbort, { once: true });
		}
	}

	const requestRender = () => {
		if (!closed) options.tui?.requestRender?.();
	};

	const maxScroll = () => Math.max(0, lastTotalLines - lastViewportHeight);

	const scrollBy = (delta: number): boolean => {
		if (delta === 0) return false;
		const next = Math.max(0, Math.min(maxScroll(), scrollTop + delta));
		if (next === scrollTop) return false;
		scrollTop = next;
		return true;
	};

	const scrollTo = (target: number): boolean => {
		const next = Math.max(0, Math.min(maxScroll(), target));
		if (next === scrollTop) return false;
		scrollTop = next;
		return true;
	};

	const computeWrapped = (contentWidth: number, maxBodyHeight: number) => {
		if (cachedWrap && cachedWrap.width === contentWidth && cachedWrap.maxBodyHeight === maxBodyHeight) {
			return cachedWrap;
		}
		let lines = wrapStructuredBody(options, contentWidth, theme);
		let hasScrollbar = false;
		if (lines.length > maxBodyHeight && contentWidth > 4) {
			hasScrollbar = true;
			lines = wrapStructuredBody(options, contentWidth - 2, theme);
		}
		cachedWrap = { width: contentWidth, maxBodyHeight, lines, hasScrollbar };
		return cachedWrap;
	};

	const render = (width: number): string[] => {
		const outerWidth = Math.max(1, width);
		const terminalRows = options.tui?.terminal?.rows ?? 24;
		const maxOverlayRows = Math.max(1, Math.min(Math.max(1, terminalRows - 2), Math.floor(terminalRows * 0.82)));

		if (outerWidth < 6) {
			const plain = (text: string) => truncateToWidth(text, outerWidth, "…", true);
			const bodyBudget = Math.max(1, maxOverlayRows - (1 + choices.length));
			const wrapped = wrapStructuredBody(options, outerWidth, theme);
			const viewportHeight = Math.max(1, Math.min(wrapped.length, bodyBudget));
			lastTotalLines = wrapped.length;
			lastViewportHeight = viewportHeight;
			const scrollLimit = Math.max(0, wrapped.length - viewportHeight);
			if (scrollTop > scrollLimit) scrollTop = scrollLimit;
			const out: string[] = [plain(options.title)];
			for (let i = 0; i < viewportHeight; i++) out.push(plain(wrapped[scrollTop + i] ?? ""));
			for (let i = 0; i < choices.length; i++) {
				const marker = i === selectedIndex ? ">" : " ";
				out.push(plain(`${marker}${i + 1}.${choices[i].label}`));
			}
			return out;
		}

		const inner = outerWidth - 2;
		const contentWidth = Math.max(1, inner - 2);
		// Fixed chrome: top border, header row, divider, divider, choices, hint row, bottom border.
		const chromeRows = 6 + choices.length;
		const maxBodyHeight = Math.max(1, maxOverlayRows - chromeRows);

		const { lines: wrapped, hasScrollbar } = computeWrapped(contentWidth, maxBodyHeight);
		const viewportHeight = Math.max(1, Math.min(wrapped.length, maxBodyHeight));
		lastTotalLines = wrapped.length;
		lastViewportHeight = viewportHeight;
		const scrollLimit = Math.max(0, wrapped.length - viewportHeight);
		if (scrollTop > scrollLimit) scrollTop = scrollLimit;

		const frameLine = (content: string) =>
			theme.fg("border", "│") + truncateToWidth(content, inner, "…", true) + theme.fg("border", "│");

		const paddedLine = (content: string) => frameLine(" " + truncateToWidth(content, contentWidth, "…", true) + " ");

		const badge = options.badge ?? " Confirm Plan Goal ";
		const badgeDisplay = truncateToWidth(badge, Math.max(1, inner - 2), "…");
		const topFill = Math.max(0, inner - 2 - visibleWidth(badgeDisplay));
		const topBorder =
			theme.fg("border", "╭──") +
			theme.fg("accent", theme.bold(badgeDisplay)) +
			theme.fg("border", "─".repeat(topFill) + "╮");
		const divider = theme.fg("border", "├" + "─".repeat(inner) + "┤");
		const bottomBorder = theme.fg("border", "╰" + "─".repeat(inner) + "╯");

		const scrollLabel =
			scrollLimit > 0 ? `${scrollTop + 1}-${Math.min(wrapped.length, scrollTop + viewportHeight)} / ${wrapped.length}` : "";
		const showScrollLabel = scrollLabel.length > 0 && contentWidth >= scrollLabel.length + 2;
		const titleMaxWidth = showScrollLabel ? Math.max(1, contentWidth - scrollLabel.length - 1) : contentWidth;
		const titleText = theme.bold(truncateToWidth(options.title, titleMaxWidth, "…"));
		const headerGap = showScrollLabel ? Math.max(1, contentWidth - visibleWidth(titleText) - scrollLabel.length) : 0;
		const headerRow = showScrollLabel ? titleText + " ".repeat(headerGap) + theme.fg("dim", scrollLabel) : titleText;

		const out: string[] = [topBorder, paddedLine(headerRow), divider];

		const thumbHeight =
			hasScrollbar && wrapped.length > 0 ? Math.max(1, Math.round((viewportHeight / wrapped.length) * viewportHeight)) : 0;
		const thumbTop =
			hasScrollbar && scrollLimit > 0 ? Math.round((scrollTop / scrollLimit) * (viewportHeight - thumbHeight)) : 0;
		const textColWidth = hasScrollbar ? Math.max(1, contentWidth - 2) : contentWidth;

		for (let i = 0; i < viewportHeight; i++) {
			const line = wrapped[scrollTop + i] ?? "";
			if (hasScrollbar) {
				const isThumb = i >= thumbTop && i < thumbTop + thumbHeight;
				const bar = isThumb ? theme.fg("accent", "┃") : theme.fg("dim", "│");
				out.push(paddedLine(truncateToWidth(line, textColWidth, "…", true) + " " + bar));
			} else {
				out.push(paddedLine(line));
			}
		}

		out.push(divider);

		for (let i = 0; i < choices.length; i++) {
			const selected = i === selectedIndex;
			const marker = selected ? "❯" : " ";
			const label = `${marker} ${i + 1}. ${choices[i].label}`;
			if (selected) {
				const highlighted = theme.fg("accent", theme.bold(truncateToWidth(label, contentWidth, "…", true)));
				out.push(frameLine(theme.bg("selectedBg", " " + highlighted + " ")));
			} else {
				out.push(paddedLine(label));
			}
		}

		const quickHint = choices.length > 1 ? `1-${Math.min(9, choices.length)} pick · ` : "";
		const hint =
			scrollLimit > 0
				? `↑/↓ select · j/k PgUp/PgDn scroll · g/G top/end · ${quickHint}enter confirm · esc cancel`
				: `↑/↓ select · ${quickHint}enter confirm · esc cancel`;
		out.push(paddedLine(theme.fg("dim", hint)));
		out.push(bottomBorder);

		return out;
	};

	const handleInput = (data: string): void => {
		if (closed) return;
		const kb = options.keybindings;

		if (kb?.matches(data, "tui.select.confirm") || matchesKey(data, Key.enter)) {
			finish(choices[selectedIndex]?.id);
			return;
		}
		if (kb?.matches(data, "tui.select.cancel") || matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
			finish(undefined);
			return;
		}
		if (kb?.matches(data, "tui.select.up") || matchesKey(data, Key.up)) {
			if (selectedIndex > 0) {
				selectedIndex--;
				requestRender();
			}
			return;
		}
		if (kb?.matches(data, "tui.select.down") || matchesKey(data, Key.down)) {
			if (selectedIndex < choices.length - 1) {
				selectedIndex++;
				requestRender();
			}
			return;
		}

		if (data === "j") {
			if (scrollBy(1)) requestRender();
			return;
		}
		if (data === "k") {
			if (scrollBy(-1)) requestRender();
			return;
		}
		if (matchesKey(data, Key.pageDown) || data === " ") {
			if (scrollBy(Math.max(1, lastViewportHeight - 1))) requestRender();
			return;
		}
		if (matchesKey(data, Key.pageUp)) {
			if (scrollBy(-Math.max(1, lastViewportHeight - 1))) requestRender();
			return;
		}
		if (matchesKey(data, Key.ctrl("d"))) {
			if (scrollBy(Math.max(1, Math.floor(lastViewportHeight / 2)))) requestRender();
			return;
		}
		if (matchesKey(data, Key.ctrl("u"))) {
			if (scrollBy(-Math.max(1, Math.floor(lastViewportHeight / 2)))) requestRender();
			return;
		}
		if (data === "g" || matchesKey(data, Key.home)) {
			if (scrollTo(0)) requestRender();
			return;
		}
		if (data === "G" || matchesKey(data, Key.end)) {
			if (scrollTo(maxScroll())) requestRender();
			return;
		}

		if (/^[1-9]$/.test(data)) {
			const idx = Number(data) - 1;
			if (idx < choices.length && idx !== selectedIndex) {
				selectedIndex = idx;
				requestRender();
			}
		}
	};

	const handleMouse = (event: TuiMouseEvent): TuiMouseEventResult | undefined => {
		if (closed) return undefined;
		if (event.type === "wheel" && typeof event.wheelDelta === "number") {
			const moved = scrollBy(event.wheelDelta);
			return { handled: true, render: moved };
		}
		return undefined;
	};

	return {
		render,
		handleInput,
		handleMouse,
		invalidate: () => {
			cachedWrap = undefined;
		},
		dispose: () => {
			closed = true;
			options.signal?.removeEventListener("abort", onAbort);
		},
	};
}

/**
 * Show the goal confirmation UI: a scrollable centered overlay in TUI mode,
 * falling back to `ctx.ui.select` in non-TUI modes (such as RPC).
 */
export async function confirmGoalProposal<T extends string = string>(
	ctx: ExtensionContext,
	options: ConfirmGoalOptions<T>,
): Promise<T | undefined> {
	if (options.signal?.aborted) return undefined;
	if (ctx.mode === "tui" && typeof ctx.ui.custom === "function") {
		return ctx.ui.custom<T | undefined>(
			(tui, theme, keybindings, done) =>
				createConfirmOverlayComponent<T>({
					badge: options.badge,
					title: options.title,
					heading: options.heading,
					fields: options.fields,
					warnings: options.warnings,
					choices: options.choices,
					tui,
					theme: asConfirmTheme(theme),
					keybindings,
					signal: options.signal,
					done,
				}),
			{
				overlay: true,
				overlayOptions: OVERLAY_OPTIONS,
				blocked: {
					kind: "permission",
					message: options.title,
				},
			},
		);
	}
	const body = formatPlainBody(options);
	const prompt = body ? `${options.title}\n\n${body}` : options.title;
	const selectedLabel = await ctx.ui.select(
		prompt,
		options.choices.map((choice) => choice.label),
		{
			signal: options.signal,
			blockedKind: "permission",
		},
	);
	return options.choices.find((choice) => choice.label === selectedLabel)?.id;
}
