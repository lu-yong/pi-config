/**
 * Q&A 交互模块 — 逐题收集用户对抽取式问题的回答。
 *
 * 接口只有一个 askExtractedQuestions：传入问题清单，拿到按序回答；任何一题
 * 被取消（Esc）都返回 null。选项渲染与按键路由是模块内部实现。
 */

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { QItem } from "./extraction.ts";

export type QuestionTakingUI = Pick<ExtensionUIContext, "custom">;

export interface ExtractedAnswer {
	question: string;
	answer: string;
}

/** 一题的最终结局：作答完成拿到答案，或用户跳过。 */
interface QuestionOutcome {
	status: "completed" | "cancelled";
	value: string;
}

/** 一题会话内的可变视图状态；对外不可见。 */
interface QuestionViewState {
	optionIndex: number;
	status: "active" | "completed" | "cancelled";
}

export async function askExtractedQuestions(
	ui: QuestionTakingUI,
	inputs: readonly QItem[],
): Promise<ExtractedAnswer[] | null> {
	const answers: ExtractedAnswer[] = [];
	for (const input of inputs) {
		const outcome = await askOneQuestion(ui, input);
		if (outcome.status !== "completed") return null;
		answers.push({ question: input.question, answer: outcome.value });
	}
	return answers;
}

async function askOneQuestion(ui: QuestionTakingUI, question: QItem): Promise<QuestionOutcome> {
	return ui.custom<QuestionOutcome>((tui, theme, _keybindings, done) => {
		const options = question.options;
		let view: QuestionViewState = { optionIndex: 0, status: "active" };
		let outcome: QuestionOutcome | undefined;
		let cachedLines: string[] | undefined;
		let cachedWidth: number | undefined;

		function refresh() {
			cachedLines = undefined;
			cachedWidth = undefined;
			tui.requestRender();
		}

		function setView(next: QuestionViewState) {
			view = next;
			refresh();
			if (outcome && view.status !== "active") done(outcome);
		}

		function render(width: number): string[] {
			const renderWidth = Math.max(1, width);
			if (cachedLines && cachedWidth === renderWidth) return cachedLines;

			const lines: string[] = [];

			function addWrapped(text: string) {
				lines.push(...wrapTextWithAnsi(text, renderWidth));
			}

			function addWrappedWithPrefix(prefix: string, text: string) {
				const prefixWidth = visibleWidth(prefix);
				if (prefixWidth >= renderWidth) {
					addWrapped(prefix + text);
					return;
				}
				const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
				const continuationPrefix = " ".repeat(prefixWidth);
				for (let i = 0; i < wrapped.length; i++) {
					lines.push(`${i === 0 ? prefix : continuationPrefix}${wrapped[i]}`);
				}
			}

			lines.push(theme.fg("accent", "─".repeat(renderWidth)));
			addWrappedWithPrefix(" ", theme.fg("text", question.question));
			lines.push("");
			for (let i = 0; i < options.length; i++) {
				const option = options[i]!;
				const isSelected = i === view.optionIndex;
				const prefix = isSelected ? theme.fg("accent", "> ") : "  ";
				const color = isSelected ? "accent" : "text";
				addWrappedWithPrefix(prefix, theme.fg(color, `${i + 1}. ${option}`));
			}
			lines.push("");
			addWrappedWithPrefix(" ", theme.fg("dim", "↑↓ 导航 • Enter 选择 • Esc 跳过"));
			lines.push(theme.fg("accent", "─".repeat(renderWidth)));
			cachedLines = lines;
			cachedWidth = renderWidth;
			return lines;
		}

		function handleInput(data: string) {
			if (view.status !== "active") return;

			if (matchesKey(data, Key.up)) {
				setView({ ...view, optionIndex: Math.max(0, view.optionIndex - 1) });
				return;
			}
			if (matchesKey(data, Key.down)) {
				const max = Math.max(0, options.length - 1);
				setView({ ...view, optionIndex: Math.min(max, view.optionIndex + 1) });
				return;
			}
			if (matchesKey(data, Key.enter)) {
				const selected = options[view.optionIndex];
				if (selected === undefined) return;
				outcome = { status: "completed", value: selected };
				setView({ ...view, status: "completed" });
				return;
			}
			if (matchesKey(data, Key.escape)) {
				outcome = { status: "cancelled", value: "" };
				setView({ ...view, status: "cancelled" });
				return;
			}
			// 其余按键（Tab、左右方向等）在选项模式下是死键
		}

		return {
			render,
			invalidate: () => {
				cachedLines = undefined;
			},
			handleInput,
		};
	});
}
