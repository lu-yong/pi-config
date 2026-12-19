# Pi Coding Agent 配置

本仓库维护 [Pi Coding Agent](https://pi.dev) 的全局扩展、技能、命令模板和部分配置文件。内容主要用于个人环境，也可供配置 Pi 时参考。

## 仓库内容

| 路径 | 内容 |
|---|---|
| `agent/extensions/` | 全局扩展、共享模块及开发测试 |
| `agent/skills/` | 本仓库维护的 `impl-with-spawn` 和 `wayfinder` 技能 |
| `agent/prompts/` | `/goal-review`、`/wayfinder` 命令模板 |
| `agent/subagent-manager/agents/` | 自定义 `code-reviewer` 子 agent 定义 |
| `agent/keybindings.json` | 键位覆盖 |
| `agent/pi-goal-x-settings.json` | pi-goal-x 全局设置（完成审计模型） |
| `web-search.json` | 网络搜索配置 |
| `docs/adr/` | 仓库的架构决策记录 |

`agent/` 对应 `~/.pi/agent/`。Pi 会自动发现 `agent/extensions/` 下的单文件扩展和带 `index.ts` 的扩展目录；共享模块不会独立加载。

## 使用与迁移

仓库不包含完整的 Pi 安装：本机包列表、模型设置和认证信息均未入库。迁移时需自行安装 Pi、所需插件和外部技能，并配置模型及凭据；仅克隆仓库不能还原完整环境。

配置文件是具体设置的依据。修改键位后可运行 `/reload`，并使用 `/hotkeys` 查看快捷键；pi-powerline-footer 的配置写在 `agent/settings.json` 的 `powerline` 块里，通过 `/powerline` 切换预设和位置。网络搜索配置中的凭据引用需要对应环境变量，迁移时也应根据实际网络环境检查配置。

## 安装插件

以下插件需要单独安装，命令默认安装到 Pi 全局配置。安装后仍需根据各插件的说明配置模型、凭据及其他本机设置。

| 插件 | 用途 | 安装命令 |
|---|---|---|
| `pi-web-access` | 网络搜索与网页内容抓取 | `pi install npm:pi-web-access` |
| `pi-powerline-footer` | Powerline 风格状态栏，含编辑器 stash、bash 模式与提示队列 | `pi install npm:pi-powerline-footer` |
| `pi-subagent-manager` | 管理可恢复的子 agent 线程 | `pi install npm:pi-subagent-manager` |
| `pi-goal-x` | 多目标管理、自动续跑与完成审计（`/goal`、`/goal-direct`） | `pi install npm:pi-goal-x` |
| `pi-blackhole` | 上下文压缩与跨压缩的工作记忆 | `pi install npm:pi-blackhole` |
| `@davecodes/pi-skill-tags` | 输入 `$` 内联引用技能并自动补全 | `pi install npm:@davecodes/pi-skill-tags` |
| `@firstpick/pi-themes-bundle` | 浅色和深色主题 | `pi install npm:@firstpick/pi-themes-bundle` |
| `@juicesharp/rpiv-ask-user-question` | 交互式结构化提问 | `pi install npm:@juicesharp/rpiv-ask-user-question` |

## 本仓库维护的扩展

| 扩展 | 用途与入口 |
|---|---|
| `readonly-mode` | 通过 `pi --readonly`、`/readonly` 或 `Ctrl+Alt+R` 启用或切换只读模式；仅可在 agent 空闲时切换。该模式限制文件修改工具和 bash 命令，但不约束所有自定义工具或 MCP，因此不是完整沙箱。 |
| `goal-plan` | 通过 `/plan <主题>` 分 3 阶段（现状、设计、Story）起草实现计划，写入 `.pi/plans/<计划>/design.md`。起草期间只允许改计划目录，bash 只读、不联网、不运行项目代码，其他工具只放行无副作用的。确认时以可滚动浮窗展示目标契约，可在当前会话开始；会话保存到磁盘时，也可选 **Yes, clear context and implement** 在新会话用定稿开始，原会话可通过 `/resume` 找回。可在 `~/.pi/agent/goal-plan-settings.json` 中预设新会话的 `provider`、`model`、`thinkingLevel` 与默认顺序 `mode`（`"preset"` / `"current"`），确认浮窗会同时提供使用预设与跟随当前会话两个新会话选项。执行由 `pi-goal-x` 管理，有需要时从设计稿提议任务树。交接失败或 reload 后可用 `/plan-start-goal` 重试，已有的实施会话会被复用。`/plan-cancel` 结束起草。依赖 `pi-goal-x`。 |
| `qna` | 在回复结束后提取问题并提供交互式回答界面，也可通过 `/qna` 手动调用。`pi-goal-x` 的目标运行时不弹出。 |
| `extmgr` | 通过 `/extmgr` 管理已安装 npm 包的启用状态；修改后在界面中应用并重载。独立扩展不在管理范围内。 |
| `subagent-goal-bridge` | 把 `pi-subagent:activity` 的异步线程数转发给 `pi-goal:busy`，等待后台子 agent 时暂缓目标自动续跑。需要下方的 manager 补丁。 |

`pi-subagent-manager@1.17.0` 尚未发布活动事件（[上游 #116](https://github.com/championswimmer/pi-subagent-manager/issues/116)）。安装或重装该版本后，在 `~/.pi` 执行 `git apply agent/extensions/subagent-goal-bridge/pi-subagent-manager-1.17.0.patch`，再 `/reload`。升级后先核对事件是否已支持。缺少事件时 bridge 不会抑制自动续跑。

`pi-powerline-footer@0.22.0` 也带一个本地补丁：它包住前一个扩展安装的编辑器组件，却不把按键透传给内层，导致 `pi-subagent-manager` 的「空输入框按 ← 打开 subagent browser、按 → 折叠」失效（`/agents tree` 不受影响）。补丁让 Powerline 编辑器把**自己没有处理**的按键转给内层编辑器；外层已处理（移动光标、改文本、弹出补全）的按键不会重复处理，粘贴不透传。全新安装或重装后，在 `~/.pi` 执行 `git apply agent/extensions/subagent-goal-bridge/pi-powerline-footer-0.22.0.patch`，再 `/reload`。升级 Powerline 后先核对上游是否已修复（它声明支持包住前一个编辑器，但 0.22.0 为止没有透传输入）；若已修复，删除这个补丁即可。

## 技能与子 agent

- [Wayfinder 使用指南](agent/skills/wayfinder/README.md)介绍如何使用 `/wayfinder` 规划多会话工作。它依赖外部命令 [taskmd](https://github.com/driangle/taskmd)，需自行安装。
- `impl-with-spawn` 提供任务拆分和子 agent 协作流程，可通过 `/skill:impl-with-spawn` 使用。
- `/goal-review` 使用 `code-reviewer` 子 agent 评审代码，依赖 `pi-subagent-manager` 和可用的 `code-review` 技能。可通过 `/agents` 管理子 agent，通过 `/agents tree` 查看线程。

除上述仓库维护的技能外，本机还可能安装其他技能和插件；具体可用内容以本机 Pi 配置为准。

## 开发与验证

在 `agent/extensions/` 和 `agent/extensions/extmgr/` 分别运行 `npm install`，安装开发和测试依赖。需要支持直接运行 TypeScript 的 Node.js 版本。

从仓库根目录运行：

```bash
node --test agent/extensions/*/*.test.ts
npm --prefix agent/extensions/extmgr test
npm --prefix agent/extensions run typecheck
```

升级 Pi 后，可运行 `npm --prefix agent/extensions run sync-pi`，将扩展开发依赖同步到当前安装的 Pi 版本。

## 未入库内容

本机的 `agent/settings.json`、模型与认证文件、会话记录、包安装目录和运行缓存不随仓库提供；完整规则见 [`.gitignore`](.gitignore) 和 [`agent/npm/.gitignore`](agent/npm/.gitignore)。不要将 API Key、认证信息或会话内容提交到仓库。
