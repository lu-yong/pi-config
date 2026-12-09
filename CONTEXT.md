# Pi Agent Context

本上下文记录 pi agent 配置仓库的领域术语（goal-plan、subagent-goal-bridge 及共享扩展模块）。目标的执行、续跑和完成审计由第三方扩展 pi-goal-x 负责，不在本仓库。

## Language

**Plan（计划）**：`/plan` 把实现计划写入 `.pi/plans/<slug>/design.md`，包含 Design 和 Story Breakdown。用户确认后，每份计划成为一个 pi-goal-x 目标的执行蓝图。需要跟踪里程碑时，执行 agent 根据计划向 pi-goal-x 提议任务树。
_避免_：planning workspace、goal design

**Plan drafting（计划起草）**：从 `/plan <topic>` 到用户确认 `propose_plan_goal` 之间的会话状态。起草状态记在会话分支的 `goal-plan` custom entry 里，按现状、设计、Story 三阶段写计划文件。起草期间 drafting 说明以系统提示 section 形式生效，Drafting guard 限制工具调用。确认时可在原会话继续，或把已确认的目标合同和计划路径交给新会话执行。
_避免_：goal overlay、drafting stage 状态机

**Drafting guard（草拟守卫）**：计划起草期间裁决工具调用的唯一守卫模块（`agent/extensions/goal-plan/guard.ts` 的 `gateDraftingToolCall`）——计划目录豁免（文件变更只有在入参指明目标且目标位于当前计划目录内时放行，目标未知一律拦截）、bash 委托 Read-only command policy 的 drafting profile、拦截 pi-goal-x 的 `create_goal`，以及全部拒绝话术都在其后。哪些工具算文件变更由 Read-only command policy 回答，本模块不持有工具清单。Pi 适配层只转发它的判决。
_避免_：工具拦截器、hook 校验

**Read-only command policy（只读命令策略）**：判定一次工具调用是否可以在不改动工作区的前提下执行的唯一策略模块（`agent/extensions/command-policy`，接口为 `classifyToolCall`）。它持有两份知识：文件变更工具清单（`FILE_MUTATION_TOOLS`，全仓库唯一一份；能从入参读出写入目标时一并给出，读不出——无 path 的锚点工具、`copy`/`move`——报「未知」，调用方须 fail-closed），以及 bash 命令的只读判定（复合命令逐段判定，解析失败一律 fail-closed）。profile 为减法限制：`standard` 为完整只读命令面（readonly-mode 使用），`drafting` 在其上额外禁止网络命令（Drafting guard 使用）。`FILE_MUTATION_TOOLS` 与 `NETWORK_COMMANDS` 导出供话术同源引用。它不知道计划目录的存在——目录豁免属于调用方。
_避免_：命令白名单、bash 校验器、工具黑名单

**Goal RPC client（goal RPC 客户端）**：本仓库访问 pi-goal-x 的唯一通道（`agent/extensions/goal-x-rpc/rpc.ts`），走 pi-goal-x 公开的事件总线 host RPC（protocol v1）。goal-plan 用它在确认后执行 `goal-direct` 建目标，qna 用它判断本会话的 focused goal 是否在运行。没有应答按「未知」处理，不当作「没有变化」。
_避免_：直接读 `.pi/goals/` 文件、import pi-goal-x 内部模块

**Busy hold（忙碌保持）**：`subagent-goal-bridge` 向 pi-goal-x 发出的 `pi-goal:busy` 计数——pi-subagent-manager 中处于 starting/running 的线程数，来自会话分支里该管理器的 registry 条目。计数大于零时 pi-goal-x 不排续跑，主会话等待子 agent 完成后由管理器唤醒。
_避免_：subagent 轮询、续跑抑制开关
