# AGENTS.md

这是我的 pi 配置仓库（~/.pi）。

改完代码后记得自查（包括 README 是否需要同步）。

提交信息用 Conventional Commits 风格：`<type>(<scope>): <subject>`，英文或中文均可。

- type：feat / fix / docs / refactor / test / chore
- scope：用模块名，如 ignore、agents、planning、extensions、extmgr、web-access、subagent-manager
- subject：祈使句、不加句号，说清做了什么

示例：

- `chore(ignore): track subagent-manager settings.json`
- `fix(agents): update code-reviewer model suggestions`
- `refactor(planning): 删除无使用方的 goalContractFromDraft`
