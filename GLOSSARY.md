# Pi Agent Glossary

本仓库（pi agent 配置：goal-plan、subagent-goal-bridge 及共享扩展模块）的领域术语。目标的执行、续跑和完成审计由第三方扩展 pi-goal-x 负责，不在本仓库。

## Language

**Plan（计划）**：`/plan` 把实现计划写入 `.pi/plans/<slug>/design.md`，包含 Design 和 Story Breakdown。用户确认后，每份计划成为一个 pi-goal-x 目标的执行蓝图。需要跟踪里程碑时，执行 agent 根据计划向 pi-goal-x 提议任务树。
_避免_：planning workspace、goal design

**Plan drafting（计划起草）**：从 `/plan <topic>` 到用户确认 `propose_plan_goal` 之间的会话状态。起草状态记在会话分支的 `goal-plan` custom entry 里，按现状、设计、Story 三阶段写计划文件。起草期间 drafting 说明以系统提示 section 形式生效，Drafting guard 限制工具调用。确认时可在原会话继续，或把已确认的目标合同和计划路径交给新会话执行。
_避免_：goal overlay、drafting stage 状态机

**Drafting guard（草拟守卫）**：计划起草期间裁决工具调用的唯一守卫模块（`agent/extensions/goal-plan/guard.ts` 的 `gateDraftingToolCall`）——通过 Plan 解析真实计划目录，执行计划目录豁免（文件变更只有在入参指明目标且目标位于当前计划目录内时放行，目标未知或路径写法在内置与 Hashline 工具间存在歧义时一律拦截）、bash 委托 Read-only command policy 的 drafting profile、其余工具仅放行 `DRAFTING_TOOLS` 白名单（未列出的 `create_goal`、codemode、web、MCP、启动子 agent 等一律拦截），以及全部拒绝话术与起草工具规则说明（`draftingToolRules`）都在其后。哪些工具算文件变更由 Read-only command policy 回答，本模块不持有工具清单。Pi 适配层只转发它的判决。
_避免_：工具拦截器、hook 校验

**Read-only command policy（只读命令策略）**：判定一次工具调用是否可以在不改动工作区的前提下执行的唯一策略模块（`agent/extensions/command-policy`，接口为 `classifyToolCall`）。它持有两份知识：文件变更工具清单（`FILE_MUTATION_TOOLS`，全仓库唯一一份；能从入参读出写入目标时一并给出，读不出——无 path 的锚点工具、`copy`/`move`——报「未知」，调用方须 fail-closed），以及 bash 命令的只读判定（复合命令逐段判定，解析失败一律 fail-closed）。`standard` profile 为完整只读命令面（readonly-mode 使用），`drafting` profile 将 bash 收窄为严格的 `DRAFTING_COMMANDS` 检查命令白名单，并禁止 shell 展开与变量赋值（Drafting guard 使用）。`FILE_MUTATION_TOOLS` 与 `DRAFTING_COMMANDS` 导出供话术同源引用。它不知道计划目录的存在——目录豁免属于调用方。
_避免_：命令白名单、bash 校验器、工具黑名单

**Goal RPC client（goal RPC 客户端）**：本仓库访问 pi-goal-x 的唯一通道（`agent/extensions/goal-x-rpc/rpc.ts`），走 pi-goal-x 公开的事件总线 host RPC（protocol v1）。goal-plan 用它在确认后执行 `goal-direct` 建目标，qna 用它判断本会话的 focused goal 是否在运行。没有应答按「未知」处理，不当作「没有变化」。
_避免_：直接读 `.pi/goals/` 文件、import pi-goal-x 内部模块

**Busy hold（忙碌保持）**：只要当前会话还有正在启动或运行的异步子 agent，目标就暂缓自动续跑，主 agent 可以结束当前轮次。前台同步等待的线程不计入。
_避免_：subagent 轮询、续跑抑制开关
