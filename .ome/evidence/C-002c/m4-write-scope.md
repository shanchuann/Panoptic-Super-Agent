# M4 治理与容量验收

日期：2026-12-09
分支：`codex/workbench-m4`，基于 M3 合并提交 `b0196ab6`。

Host 在 Team 任务领取或重新分配为进行中状态前检查活动任务写域；重叠时拒绝转换、保留任务状态并写入项目审计，任务板显示冲突对象。工作台显示成员数与任务数及各自 Team 上限，Lead 不计入成员上限。浏览器用 `maxMembers: 2`、`maxTasks: 8` 覆盖验证：第三名成员与第九项任务都被拒绝；计数保持在 2/2 与 8/8；两类失败事件进入工作台，拒绝写入项目审计。Team 工具直接创建任务达到上限时也会保留 `TEAM_TASK_LIMIT` 拒绝审计。

取消恢复验收确认：打断成员的项目 Run 后，成员状态变为 inactive（工作台显示 idle），Run 与任务取消，Node 父子进程均退出且没有活动 Job。项目恢复场景覆盖三种操作中断点，并验证已提交效果在重启后不会重复执行；另验证同一 Run 暂停后恢复并完成。

本轮实际运行的检查：

- `pnpm run typecheck`：5/5 门禁通过。
- `pnpm run build:artifacts`：8/8 门禁通过。
- `pnpm run build:check`：2/2 门禁通过。
- Team、Workbench projection/events、persistence、Team tools 与 Workspace 定向单测：6 个文件、249/249 用例通过。命令：`pnpm exec vitest run packages/experimental/agent-team/tests/team.spec.ts packages/experimental/agent-team/tests/workbench-projection.spec.ts packages/experimental/agent-team/tests/projection-events.spec.ts packages/experimental/agent-team/tests/persistence.spec.ts packages/experimental/tool-agent-team/tests/tool-team.spec.ts packages/workspace/workspace/tests/workspace.spec.ts`。
- `$env:DSH_SNAPSHOT='replay'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts`：6/6 通过。随后加入的成员空闲断言、工具超限审计和容量不变断言分别在定向场景复跑通过。
- `$env:DSH_SNAPSHOT='replay'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts apps/web/tests/project-conversation.e2e.ts -t 'stops a member Run and its promoted Node process tree|recovers an operation interrupted after commit without repeating its effect|pauses and resumes the same Run'`：2 个文件、2/2 选中用例通过，原始输出见 [打断与暂停](m4-intervention.txt)。
- `$env:DSH_SNAPSHOT='replay'; pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'recovers an operation interrupted'`：3/3 通过，原始输出见 [恢复去重](m4-recovery.txt)。
- `pnpm run doc-sync`（`DSH_GATE_CONCURRENCY=2`）：首次 34 项通过、9 项失败。修复生成内容并复验后，重跑为 39 项通过、4 项失败，原始输出见 [最新 doc-sync 日志](m4-doc-sync-retry-2.txt)。剩余失败位于既有流程笔记链接、旧 ADR 双语配对、历史状态/研究记录中的仓库引用和具体术语，均未指向本次 M4 文件。
- 按注释要求重试 `pnpm run verify-cli-help`：退出码 0，7 份帮助页均为最新，原始输出见 [CLI help 重试](m4-cli-help-retry.txt)；客户端 i18n、升级指南、文档预算和本功能双语配对检查通过。

M4 的写域、上限、打断和恢复路径已有可执行证据。C-002c 仍需完成最终全卡逐项复核，并处理或明确记录全库文档门禁失败；M5 价值基线尚未启动，阶段 2 尚未放行。实验功能仍默认关闭。
