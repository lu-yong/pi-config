# AGENTS.md

这是我的 pi 配置仓库（`~/.pi`）。

## 交付与审查

- **代码自查**：改完代码后进行自查，并确认 README 等文档是否需要同步更新。
- **变更审查**：交付前按改动类型派发对应审查子代理（跨类型可分别派发，建议独立上下文）。
  - **独立裁决**：主代理独立核实并裁决审查意见，对最终交付负责，避免无依据或超出任务范围的修改。
  - **聚焦复核**：首轮全面审查，后续复核聚焦已发现问题及修复引入的回归；反复修复不收敛时，及时按工程原则转换思路。
  - **轮次上限**：同一批变更最多进行 3 轮审查（含首轮），达到上限后结束审查循环，由主代理自主决策、修复和验证。
  - **持续推进**：不因审查轮次耗尽或局部问题中断整体任务；仅在确需用户决策、授权或存在无法自主解决的实质性阻塞时请求用户介入。

## 提交规范

提交信息遵循 Conventional Commits 风格：`<type>(<scope>): <subject>`，英文或中文均可。

- `type`：`feat` / `fix` / `docs` / `refactor` / `test` / `chore`
- `scope`：模块名，如 `ignore`、`agents`、`planning`、`extensions`、`extmgr`、`web-access`、`subagent-manager`
- `subject`：祈使句、不加句号，说清做了什么

示例：

- `chore(ignore): track subagent-manager settings.json`
- `fix(agents): update code-reviewer model suggestions`
- `refactor(planning): 删除无使用方的 goalContractFromDraft`
