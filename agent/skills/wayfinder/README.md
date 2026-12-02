# Personal Wayfinder — 使用指南（给人看）

这份 README 是**用户向**说明：什么时候用、怎么用、边界在哪。  
给 agent 的方法论与命令约定分别在：

- [SKILL.md](./SKILL.md) — 方法与纪律（英文）
- [TASKMD-CONVENTION.md](./TASKMD-CONVENTION.md) — taskmd 字段/CLI 约定（英文）
- `pi/agent/prompts/wayfinder.md` — `/wayfinder` 薄入口

---

## 一句话

> **Wayfinder 管「路线怎么定」；Planning 管「路线怎么走完」。**  
> 雾浓用 Wayfinder，雾散就离开它。

它在本地用 **taskmd** 维护一张决策地图（Map）和若干决策票据（Ticket），一次只推进一张 Ticket，直到到达 Destination 的路径足够清楚。

---

## 它解决什么 / 不解决什么

### 解决

- 目标太大，一个 agent session 装不下
- 终点还看得见，但路径裹在雾里
- 需要先 **研究 / 盘问 / 原型 / 准备** 才能做方向选择
- 希望过几天回来还能接上「现在决策到哪了」

### 不解决

- 普通待办列表、日常 issue 管理
- 已经决策清楚后的**实现进度**（那是 Planning Files Runtime）
- 自动写生产代码、交付 destination 本身
- 团队多人认领 / 协作看板（本版刻意去掉）

---

## 和仓库里其它系统的边界

| 系统 | 角色 | 数据位置 |
|---|---|---|
| **Personal Wayfinder** | 决策期导航 | `.pi/wayfinder/tickets/` |
| **taskmd** | 本地后端 + 给人看的 Web UI | 同上（CLI/Web 操作） |
| **Planning Files Runtime** | 实现期进度与 goal overlay | `.pi/planning/` |

```text
雾里选路  →  Wayfinder（decide）
路清了    →  /plan-goal-set · /plan-goal-impl 或直接写代码（build）
```

不要把 Wayfinder Ticket 和 Planning Task 混叫「task」。

---

## 核心概念（记这几个就够）

| 词 | 是什么 |
|---|---|
| **Destination** | 这张图要到达的终点（够清楚的「到了长什么样」） |
| **Map** | 一张总览对象：终点、笔记、已决、雾、范围外 |
| **Chart** | *动作/模式*：澄清并**画出** Map（不是另一种对象） |
| **Ticket** | 一张决策/调查/原型/准备单元（不是实现任务） |
| **Frontier** | 依赖已满足、可以成为下一张 Current 的 pending Tickets |
| **Current Ticket** | 当前 session 正在推进的那一张 |
| **Not Yet Specified** | 在范围内但还说不精 → 正式的「雾」 |
| **Out of Scope** | 看得见但不属于本 Destination → 正式的「不做」 |

### Chart vs Map（容易混）

- **Map** = 地图本体（产物，会落盘）
- **Chart** = 制图 / 开图（`Chart the Map` 模式）
- **Work Through the Map** = 拿着已有地图往前走

```text
Chart  →  产生 / 重画 Map
Work   →  在已有 Map 上前进
```

---

## 前置条件

1. 本机已安装 **taskmd**（`command -v taskmd`）
2. 在**目标工作目录**启动 Pi（`.pi/wayfinder/tickets/` 固定跟随**当前 Pi 会话工作目录**，与 `.pi/planning/` 同级；不要建到父目录、子目录或 `~/.pi/wayfinder/`，否则 `/wayfinder handoff` 无法衔接）

没有 taskmd 时：skill 会停，并要求你自己装或**明确授权** agent 安装。  
**不会**偷偷换成别的 issue tracker。

---

## 命令一览

| 命令 | 作用 |
|---|---|
| `/wayfinder` | 智能续航：看状态，自动进入 chart 或 work |
| `/wayfinder init` | 检查依赖 + 建 workspace，**不**建 Map |
| `/wayfinder chart <topic>` | 开新图（需要 topic；会先短澄清再落盘） |
| `/wayfinder work [名字]` | 推进一张 Current Ticket（可点名） |
| `/wayfinder status` | 只读状态，不改数据 |
| `/wayfinder ui` | 在独立 Herdr pane 开 taskmd Web UI（给人看，不切走焦点） |
| `/wayfinder handoff [Map 完整标题]` | 检查所有 Ticket，把决策交给 Planning Files Runtime 起草目标 |
| `/wayfinder help` | 命令说明 |

数据目录（固定在当前 Pi 会话工作目录下，与 `.pi/planning/` 同级，通常被 `.pi/` gitignore）：

```text
$PWD/.pi/wayfinder/tickets/
```

---

## 推荐日常用法

### 第一次在某个 repo

```text
/wayfinder init
/wayfinder chart 我想做的模糊主题……
```

`chart` 会：

1. 短澄清 Destination 与边界  
2. 创建 Active Map（标题形如 `Wayfinder: <Destination>`）  
3. 创建第一批能说清的 Tickets 并接依赖  
4. 说不清的进 Not Yet Specified；明确不做的进 Out of Scope  

### 之后每次回来

```text
/wayfinder status    # 可选：先看一眼
/wayfinder           # 或 /wayfinder work
```

默认行为：

- 已有 Current Ticket → 继续它  
- 没有 → 从 Frontier 选（你点名优先）  
- **一次只认真推进一张** Ticket  

### 想自己看图 / 依赖

```text
/wayfinder ui
```

在 Herdr 内运行 Pi（`HERDR_ENV=1`）时，默认在独立终端 pane 启动，不切走当前焦点；浏览器打开 `http://localhost:8080`（端口以实际为准）。agent 会报告 pane ID 和启动证据，不能仅凭命令已发送就宣称服务就绪。
没有 Herdr 时提供手动终端命令；没有 taskmd 时先按前置条件处理，不会静默安装。可在服务 pane 中按 Ctrl+C 停止；该服务不是 Pi 子 agent，也不由子 agent 完成通知管理。
**人**用 Web UI 查看/偶尔手改；**agent** 仍用 CLI 改状态。

### 决策够清了

当：

1. Destination 够清楚  
2. 关键决策已在 Decisions So Far  
3. Frontier 上不再有「还得先决策」的 Ticket  
4. 剩下主要是「怎么实现」  

在当前会话工作目录运行 `/wayfinder handoff`。命令检查整张 Map。`pending`、`in-progress`、`blocked` 都会挡住交接；`completed` 必须写有 Resolution；`cancelled` 按已退出范围处理。`Not Yet Specified` 里还有待决事项时，命令会显示具体内容。

如果当前目录缺少 `.pi/wayfinder/tickets/`（或里面没有 Map），`/wayfinder handoff` 会自动扫描父目录、子目录以及漏掉 `/tickets/` 的 `.pi/wayfinder/`，在报错中指出实际位置，方便你移回当前目录或切换目录后重试。

没有待决事项时，`Not Yet Specified` 可以留空，也可以写 `无待决事项`。检查通过后，Planning Files Runtime 用 Destination、Notes、Decisions So Far、Out of Scope 和每张已完成 Ticket 的 Resolution 进入 `/plan-goal-set` 起草流程。Pi 收到起草消息后会完成 Map。如果启动中断，重新运行 `/wayfinder handoff` 会用最新决策继续同一份草稿。目标就绪后，由你运行 `/plan-goal-impl` 开始实现。

默认选 Active Map；只有一张已完成的 Map 且没有 Active Map 时也可直接交接。有多张历史 Map 时用完整标题，例如 `/wayfinder handoff Wayfinder: 离线导出`。若当前仓库已有另一个 planning goal，可用 `/planning-goal` 查看。

---

## Ticket 类型（规划层）

| 类型 | 用途 | 常见本地能力 |
|---|---|---|
| `research` | 查清事实 | `/subagent scout <问题>`，只读调查当前代码库 |
| `grilling` | 和你对决策 | `grill-with-docs` |
| `prototype` | 廉价验证手感 | `prototype` |
| `setup` | 解锁后续决策的准备工作 | 无固定 skill |

实现阶段的拆分任务 **不要** 往这里塞。

---

## 硬边界（用的时候请记住）

1. **Plan, don't do** — 默认不交付生产实现  
2. **Single-Ticket Session** — 一次主推一张 Ticket  
3. **一个 repo 同时只有一个 Active Map**  
4. Destination 大变 → **关旧图、开新图**，不原地拧成另一件事  
5. **parent = 归属**；**dependency = 谁挡谁**（Frontier 只看依赖）  
6. 结论 **双写**：Ticket 全文 + Map Decisions So Far 一行摘要  
7. 雾和范围外要写正式区块，别装成已经想清楚或假装没看见  

---

## 最小心智图

```text
/wayfinder chart <topic>
        │
        ▼
   Active Map
   ├── Tickets + 依赖
   ├── Decisions So Far
   ├── Not Yet Specified（雾）
   └── Out of Scope（不做）
        │
        ▼
/wayfinder work  ──(一张)──►  决策变清
        │
        ▼
   实现阶段（Planning / 写代码）
```

---

## 文件导航

| 文件 | 给谁看 | 内容 |
|---|---|---|
| **README.md（本文件）** | 你 | 何时用、怎么用、边界 |
| SKILL.md | agent | 完整方法论与纪律 |
| TASKMD-CONVENTION.md | agent | taskmd 标签/状态/命令 |
| `../../prompts/wayfinder.md` | 触发 | 薄快捷入口，不重复方法 |

---

## 不该用的反例

| 场景 | 更好选择 |
|---|---|
| 「帮我实现这个已定方案」 | Planning / 直接实现 |
| 「这段代码怎么读」 | `/subagent scout <问题>` |
| 「列一下今天要改的文件」 | 普通清单，不必开 Map |
| 「顺手把 planning-files-runtime 也融进来」 | 明确 Out of Scope，另开图或以后再说 |

---

## 版本定位

- **个人本地 skill**，放在本 dotfiles 仓库，不为分发  
- 后端固定为 **taskmd**（显式依赖）  
- 与 **Planning Files Runtime 隔离**，除非以后单独决定融合  
- skill/约定文档为英文；本 README 为中文用户指南  
