/**
 * Q&A 抽取器 — 从 AI 回复中提取问题，统一交给 ./interaction.ts 交互模块回答
 * 自动触发: AI 回复完成后自动检测问题并弹出选择（可用 extensions-settings.json 的 qna.autoExtract 关掉）
 * 手动触发: /qna（不受 qna.autoExtract 影响）
 *
 * 这一层是适配器：pi 运行时钩子、goal 抑制与去重集合都在实例内持有，
 * 配置读取/模型解析回退在 settings.ts，抽取管线在 extraction.ts。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Model, ThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
import { BorderedLoader, getAgentDir } from "@earendil-works/pi-coding-agent";

import { focusedGoalRunning, isGoalXLoaded } from "../goal-x-rpc/rpc.ts";
import {
	EXTRACT_QUESTIONS_TOOL,
	SYSTEM_PROMPT,
	type BranchEntry,
	type ExtractionParseResult,
	buildExtractionUserPrompt,
	extractQuestionsFromResponse,
	fingerprint,
	getLastAssistantText,
	shouldAutoExtract,
} from "./extraction.ts";
import { askExtractedQuestions } from "./interaction.ts";
import { loadQnaSettings, resolveExtractionTarget, type QnaSettings } from "./settings.ts";

const ACTIVE_GOAL_QNA_BLOCK_MESSAGE =
	"当前有运行中的 goal，/qna 已禁用，以避免打断目标的自动执行。请先暂停或完成目标后再使用 /qna。";

export interface QnaOptions {
	/** Override the directory holding `extensions-settings.json` (defaults to Pi's agent dir). */
	agentDir?: string;
}

/**
 * 抽取的三种结局。刻意不用 `string | null`：
 * modelRegistry.streamSimple(...).result() 在**错误和中止时都 resolve**
 * （pi-ai/dist/utils/event-stream.js 的 AssistantMessageEventStream），provider 把整个流循环
 * 包在 try/catch 里，catch 中先把 stopReason 置为 "aborted"/"error" 再 push error 事件。
 * 所以 429/402/500 这类失败会以 `stopReason === "error"` + 空 content 的形式**正常返回** ——
 * 用 falsy 判定会把它和"用户按了 Esc"混为一谈，还顺手丢掉 provider 已经写好的 errorMessage。
 */
type ExtractionOutcome =
	| { kind: "aborted" }
	| { kind: "error"; message: string }
	| { kind: "result"; parsed: ExtractionParseResult };

function errorMessageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function lastAssistantText(ctx: ExtensionContext): string | undefined {
	return getLastAssistantText(ctx.sessionManager.getBranch() as unknown as BranchEntry[]);
}

async function prepareExtraction(
	ctx: ExtensionContext,
	settings: QnaSettings,
): Promise<{ model: Model<any>; thinking: ThinkingLevel | undefined } | null> {
	const registry = ctx.modelRegistry;
	const target = await resolveExtractionTarget<Model<any>>({
		settings,
		mainModel: ctx.model!,
		find: (provider, id) => registry.find(provider, id),
		hasConfiguredAuth: (model) => registry.hasConfiguredAuth(model),
		resolveAuth: async (model) =>
			// Preserve the existing auth-failure fallback preflight, but never carry its
			// credential snapshot into a request. streamSimple resolves native provider
			// auth again at request time (including endpoint, headers and provider env).
			(await registry.getApiKeyAndHeaders(model)).ok,
	});
	for (const notice of target.notices) {
		ctx.ui.notify(notice.message, notice.level);
	}
	if (!target.ok) return null;
	return { model: target.model, thinking: target.thinking };
}

export default function qnaExtension(pi: ExtensionAPI, options: QnaOptions = {}): void {
	/** 本扩展实例内已处理过的消息指纹，防止重复触发且不跨实例泄漏 */
	const processedMessageIds = new Set<string>();

	const readSettings = (): QnaSettings => loadQnaSettings(options.agentDir ?? getAgentDir());

	// Ask pi-goal-x only when it is loaded (its /goal-settings command always is), so
	// sessions without it do not wait for an RPC timeout before every Q&A.
	async function isGoalRunning(ctx: ExtensionContext): Promise<boolean> {
		try {
			if (!pi.events || !isGoalXLoaded(pi.getCommands())) return false;
			return (await focusedGoalRunning(pi.events, ctx.sessionManager.getSessionId())) === true;
		} catch {
			return false;
		}
	}

	async function runQna(ctx: ExtensionContext, lastText: string, settings: QnaSettings): Promise<void> {
		const prepared = await prepareExtraction(ctx, settings);
		if (!prepared) return;
		const { model, thinking } = prepared;

		const outcome = await ctx.ui.custom<ExtractionOutcome>((tui, theme, _keybindings, done) => {
			// 显示实际使用的模型，回退发生时不会误导。
			const loader = new BorderedLoader(tui, theme, `抽取问题中... (${model.id})`);
			loader.onAbort = () => done({ kind: "aborted" });

			const doExtract = async (): Promise<ExtractionOutcome> => {
				const userMessage: UserMessage = {
					role: "user",
					content: [{ type: "text", text: buildExtractionUserPrompt(lastText) }],
					timestamp: Date.now(),
				};
				// The current runtime owns provider dispatch and request-time auth.
				// streamSimple accepts the normalized thinking level, unlike stream.
				const response = await ctx.modelRegistry
					.streamSimple(
						model,
						{ systemPrompt: SYSTEM_PROMPT, messages: [userMessage], tools: [EXTRACT_QUESTIONS_TOOL] },
						{ reasoning: thinking, signal: loader.signal },
					)
					.result();
				if (response.stopReason === "aborted") return { kind: "aborted" };
				if (response.stopReason === "error") {
					return { kind: "error", message: response.errorMessage ?? "provider 返回了错误但没有给出错误信息" };
				}
				return { kind: "result", parsed: extractQuestionsFromResponse(response.content) };
			};

			// Terminal error/aborted responses resolve; also cover a synchronous throw
			// or a rejected result from an extension-provided registry implementation.
			doExtract().then(done, (error) => done({ kind: "error", message: errorMessageOf(error) }));
			return loader;
		});

		if (outcome.kind === "aborted") {
			ctx.ui.notify("取消了抽取", "info");
			return;
		}
		if (outcome.kind === "error") {
			ctx.ui.notify(`抽取失败（${model.id}）：${outcome.message}`, "error");
			return;
		}

		const { parsed } = outcome;
		// 拿到了响应但没有任何文本或工具调用：和中止、报错、无法解析都分开报，便于排查。
		if (parsed.kind === "empty") {
			ctx.ui.notify(`抽取模型 ${model.id} 没有返回任何文本`, "error");
			return;
		}
		if (parsed.kind === "unparseable") {
			ctx.ui.notify(`抽取模型 ${model.id} 返回了无法解析的内容（${parsed.reason}）`, "warning");
			return;
		}
		if (parsed.kind === "none") {
			ctx.ui.notify("未在 AI 回复中发现问题", "info");
			return;
		}

		processedMessageIds.add(fingerprint(lastText));

		const answers = await askExtractedQuestions(ctx.ui, parsed.questions);
		if (!answers) {
			ctx.ui.notify("已跳过 Q&A", "info");
			return;
		}

		const result =
			"### Q&A 汇总\n\n" +
			answers.map(({ question, answer }) => `**Q: ${question}**\nA: ${answer}`).join("\n\n") +
			"\n\n---\n提交后 AI 将根据你的回答继续处理。";

		ctx.ui.setEditorText(result);
		ctx.ui.notify(`已汇总 ${answers.length} 个问题，编辑后提交即可`, "info");
	}

	pi.on("agent_settled", async (_event, ctx) => {
		if (ctx.mode !== "tui" || !ctx.model) return;
		// 纯内存的判定放最前面：绝大多数回复根本不带尾部问号，不该为它们读盘。
		const lastText = lastAssistantText(ctx);
		if (!lastText || !shouldAutoExtract(lastText, processedMessageIds)) return;
		const settings = readSettings();
		if (!settings.autoExtract) return;
		if (await isGoalRunning(ctx)) return;

		await runQna(ctx, lastText, settings);
	});

	pi.registerCommand("qna", {
		description: "从最后一条 AI 回复中提取问题，箭头选择回答",
		handler: async (_args, ctx) => {
			if (await isGoalRunning(ctx)) {
				ctx.ui.notify(ACTIVE_GOAL_QNA_BLOCK_MESSAGE, "warning");
				return;
			}
			if (ctx.mode !== "tui") {
				ctx.ui.notify("qna 需要交互模式", "error");
				return;
			}
			if (!ctx.model) {
				ctx.ui.notify("未选择模型", "error");
				return;
			}

			const lastText = lastAssistantText(ctx);
			if (!lastText) {
				ctx.ui.notify("未找到 AI 回复", "error");
				return;
			}
			// 手动入口刻意不看 autoExtract：那个开关只管自动触发。
			await runQna(ctx, lastText, readSettings());
		},
	});
}
