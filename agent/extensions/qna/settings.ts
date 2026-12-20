/**
 * qna 扩展的配置加载与抽取模型解析 — 依赖 extension-settings 读取分节，
 * 将同步查表与异步鉴权回退收归同一深模块。
 *
 * 配置位置: ~/.pi/agent/extensions-settings.json 顶层的 "qna" 键。
 * 抽取模型通过 { provider, id, thinking } 指定。
 *
 * 全部字段都是可选的：文件缺失、JSON 损坏、类型不对，一律降级到默认值，绝不抛异常 ——
 * 配置出问题不能让 /qna 不可用。
 */

import { loadExtensionSection } from "../extension-settings/settings.ts";

const QNA_SETTINGS_KEY = "qna";

/** 自动触发默认开启，保持改造前的行为 */
const DEFAULT_AUTO_EXTRACT = true;

/** 与 pi-ai 的 ThinkingLevel 对齐；保持零 pi-ai 运行时依赖 */
const THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type QnaThinkingLevel = (typeof THINKING_LEVELS)[number];

/** extensions-settings.json 里 qna.model 的形状 */
export interface QnaModelRef {
	provider: string;
	id: string;
	thinking: QnaThinkingLevel | null;
	/** thinking 字段存在但取值不合法 —— 需要提示，不能当没看见 */
	invalidThinking: boolean;
}

export interface QnaSettings {
	autoExtract: boolean;
	/** 未配置或配置不合法时为 null，表示沿用主模型 */
	model: QnaModelRef | null;
	/**
	 * qna.model 这个键是否写了东西。用来区分"根本没配"（默认路径，不提示）
	 * 和"配了但不合法"（要提示），两种情况的 model 都是 null。
	 */
	modelConfigured: boolean;
}

export function defaultQnaSettings(): QnaSettings {
	return { autoExtract: DEFAULT_AUTO_EXTRACT, model: null, modelConfigured: false };
}

function normalizeThinking(value: unknown): { thinking: QnaThinkingLevel | null; invalid: boolean } {
	if (value === undefined || value === null) return { thinking: null, invalid: false };
	if (typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value)) {
		return { thinking: value as QnaThinkingLevel, invalid: false };
	}
	return { thinking: null, invalid: true };
}

/**
 * qna.model 的规范化。provider / id 缺失或类型不对时返回 null（调用方据此回退到主模型）。
 * thinking 非法只是丢掉 thinking，不牵连模型本身 —— 模型引用本身是好的。
 */
function normalizeQnaModelRef(value: unknown): QnaModelRef | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	if (!provider || !id) return null;
	const { thinking, invalid } = normalizeThinking(raw.thinking);
	return { provider, id, thinking, invalidThinking: invalid };
}

/** 规范化 qna 配置分节本身；任何形状异常都降级到默认值 */
export function normalizeQnaSection(section: unknown): QnaSettings {
	if (!section || typeof section !== "object" || Array.isArray(section)) return defaultQnaSettings();
	const raw = section as Record<string, unknown>;
	const rawModel = raw.model;
	return {
		autoExtract: typeof raw.autoExtract === "boolean" ? raw.autoExtract : DEFAULT_AUTO_EXTRACT,
		model: normalizeQnaModelRef(rawModel),
		modelConfigured: rawModel !== undefined && rawModel !== null,
	};
}

/**
 * 从 `agentDir/extensions-settings.json` 按需读取 `qna` 分节，
 * 改完配置无需 `/reload` 即生效。
 * 顶层 warnings（如 JSON 损坏、读取失败）按 qna 既有策略静默降级为默认值，
 * 避免自动触发路径频繁弹窗干扰会话。
 */
export function loadQnaSettings(agentDir: string): QnaSettings {
	try {
		const { section } = loadExtensionSection(agentDir, QNA_SETTINGS_KEY);
		return normalizeQnaSection(section);
	} catch {
		// 读取失败一律按"未配置"处理，配置问题不该让 /qna 不可用
		return defaultQnaSettings();
	}
}

// ---- 抽取模型的完整解析与回退 ----

export interface ExtractionNotice {
	message: string;
	level: "warning" | "error";
}

export type ExtractionTargetResult<TModel> =
	| { ok: true; model: TModel; thinking: QnaThinkingLevel | undefined; notices: ExtractionNotice[] }
	| { ok: false; notices: ExtractionNotice[] };

export interface ResolveExtractionTargetOptions<TModel extends { provider: string; id: string }> {
	settings: QnaSettings;
	/** ctx.model —— 任何解析或鉴权失败的兜底 */
	mainModel: TModel;
	/** ctx.modelRegistry.find */
	find: (provider: string, id: string) => TModel | undefined;
	/** ctx.modelRegistry.hasConfiguredAuth */
	hasConfiguredAuth: (model: TModel) => boolean;
	/** 异步鉴权预检（如检查 getApiKeyAndHeaders().ok），抛错按 false 处理 */
	resolveAuth: (model: TModel) => Promise<boolean>;
}

async function safeResolveAuth<TModel>(
	resolveAuth: (model: TModel) => Promise<boolean>,
	model: TModel,
): Promise<boolean> {
	try {
		return await resolveAuth(model);
	} catch {
		return false;
	}
}

/**
 * 选出本次抽取用的模型并完成异步鉴权预检。
 * 配置缺失、字段不全、模型不在目录里、未配置或无法解析 API key —— 全部回退到主模型，
 * 且除"根本没配"之外都带一条可见提示；主模型也无法鉴权才返回失败。
 */
export async function resolveExtractionTarget<TModel extends { provider: string; id: string }>(
	options: ResolveExtractionTargetOptions<TModel>,
): Promise<ExtractionTargetResult<TModel>> {
	const { settings, mainModel, find, hasConfiguredAuth, resolveAuth } = options;
	const notices: ExtractionNotice[] = [];
	const ref = settings.model;

	if (!ref) {
		// 区分"没写 model"（默认路径，不打扰用户）和"写了但不合法"（必须提示）。
		if (settings.modelConfigured) {
			notices.push({
				level: "warning",
				message: `qna.model 配置不完整（需要 provider 和 id 两个非空字符串），本次抽取回退到主模型 ${mainModel.id}`,
			});
		}
	} else {
		const label = `${ref.provider}/${ref.id}`;
		const found = find(ref.provider, ref.id);
		if (!found) {
			notices.push({
				level: "warning",
				message: `qna.model 指定的 ${label} 不在可用模型目录里，本次抽取回退到主模型 ${mainModel.id}`,
			});
		} else if (!hasConfiguredAuth(found)) {
			notices.push({
				level: "warning",
				message: `qna.model 指定的 ${label} 没有可用的 API key，本次抽取回退到主模型 ${mainModel.id}`,
			});
		} else {
			if (ref.invalidThinking) {
				notices.push({
					level: "warning",
					message: `qna.model.thinking 取值无效（可选 ${THINKING_LEVELS.join(" / ")}），本次抽取不指定 thinking`,
				});
			}
			// hasConfiguredAuth 只看 provider 级配置，真正取 key 仍可能失败（OAuth 过期等）。
			if (await safeResolveAuth(resolveAuth, found)) {
				return { ok: true, model: found, thinking: ref.thinking ?? undefined, notices };
			}
			notices.push({
				level: "warning",
				message: `抽取模型 ${found.provider}/${found.id} 取不到 API key，本次抽取回退到主模型 ${mainModel.id}`,
			});
		}
	}

	if (await safeResolveAuth(resolveAuth, mainModel)) {
		return { ok: true, model: mainModel, thinking: undefined, notices };
	}
	notices.push({
		level: "error",
		message: `无法为主模型 ${mainModel.id} 取得 API key`,
	});
	return { ok: false, notices };
}
