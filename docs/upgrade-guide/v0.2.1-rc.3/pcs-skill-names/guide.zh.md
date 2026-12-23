---
kind: upgrade-guide
description: "仓库技能已改用 pcs- 前缀，已保存的 dsh- 技能命令无法再加载对应技能。"
---

# 更新仓库技能命令

[English](guide.md) | 中文

## 变更

从 v0.2.1-rc.3 升级本仓库后，下列 18 个工作区技能的名称和目录发生变化。PCS 会把无法匹配的斜杠命令（如 `/dsh-translate-docs`）当作普通文本。已保存的会话、项目数据、提供方设置和包名均保持不变。

## 迁移

1. 按下表更新保存的提示词、快捷方式和自动化脚本。用户命令保留斜杠。例如，扩展翻译流程改用 `/pcs-translate-docs`，仍需用户显式调用。
2. 将 `.agents/skills/` 下的路径改为新目录名。入口文件名保留 `SKILL.md`。只有模型能调用 `pcs-pr-description`，在智能体指令中直接写技能名，省略斜杠。
3. 在 PCS 中重新打开工作区，确认技能列表中有 `pcs-code-review`。发送带 `/pcs-code-review` 的评审请求，确认 PCS 加载了评审指令。

| 原名称 | 新名称 |
| --- | --- |
| `dsh-archive-agent-notes` | `pcs-archive-agent-notes` |
| `dsh-ci-test-reliability` | `pcs-ci-test-reliability` |
| `dsh-client-ui-ux` | `pcs-client-ui-ux` |
| `dsh-code-review` | `pcs-code-review` |
| `dsh-create-upgrade-guide` | `pcs-create-upgrade-guide` |
| `dsh-doc` | `pcs-doc` |
| `dsh-error-handling` | `pcs-error-handling` |
| `dsh-find-simplifications` | `pcs-find-simplifications` |
| `dsh-merging-stacked-prs` | `pcs-merging-stacked-prs` |
| `dsh-official-plugin-artwork` | `pcs-official-plugin-artwork` |
| `dsh-pr-description` | `pcs-pr-description` |
| `dsh-pre-push-checks` | `pcs-pre-push-checks` |
| `dsh-prose-standard` | `pcs-prose-standard` |
| `dsh-responsive-ui` | `pcs-responsive-ui` |
| `dsh-session-projection` | `pcs-session-projection` |
| `dsh-speed-up-perf` | `pcs-speed-up-perf` |
| `dsh-translate-docs` | `pcs-translate-docs` |
| `dsh-trim-cot-leakage` | `pcs-trim-cot-leakage` |
