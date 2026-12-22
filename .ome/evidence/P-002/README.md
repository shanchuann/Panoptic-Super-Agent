# P-002 项目计划的确认与执行

## 当前行为

项目主会话的 `/plan` 和自动提案共用一次正式审阅。先问清需求，再由 `project_plan` 提交目标、约束、有序步骤与逐项验收条件。说明文字不能授权执行。计划卡可查看原文、拒绝、要求修改或确认。只有确认会创建任务。普通问答与未进入计划流程的局部修改沿用现有权限。

项目域先保存待审事件，等待期间不持有项目写锁。审计以主会话、调用序号、修订号及内容摘要关联工作区和任务。所有者决定与任务在同一次项目更新中提交。拒绝、取消、过期和重启中断分别留痕。重启后不恢复旧问题的答复通道，必须提出新修订。已确认的计划也受有效期限制，从提案起算，沿用 `maxRunDurationMs`，默认 30 分钟。该决定不扩大工具权限。

Host 在审批前与工具派发前核对计划，账本登记及派发时复核 Run。审批后仍需启动同一修订的任务。原生与 PTC 嵌套工具共用检查。计划受限时只允许单独的 PTC 控制和检查调用，参数必须是 JSON。Host 直接派发对应工具，不求值程序文本。带额外语句或提权参数的程序不走此路径。

## 当前验证

在 Windows 的 `codex/p002-stale-plan` 上从 PR #140 原提交继续。基线包含 PR #137。使用临时工作区、脚本化模型和真实 Host。未调用外部 CLI 或启动 M5。

- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/core/tool-executor-ptc/tests/ptc.spec.ts packages/client/ui-user-questions/tests/plan-review-panel.client.spec.tsx packages/core/tools/tests/project-control.spec.ts`，5 个文件，314 项通过。覆盖并发重放、内容快照、换序、过期、重启、执行者不匹配、直接与嵌套的写入和命令拦截、客户端拒绝和 PTC 参数解析。
- 首次项目域测试发现中断后修订号被复用，修复后按上次提案递增。最初的 PTC 回放等待超时，日志显示标准预设没有 `run_code`。尝试按会话传入预设被项目创建接口拒绝。改用 Web 测试启动器选择 PTC，专项回放通过。早期问询回放有旧构建及等待超时，重建后显式问询、PTC、跨 Host 对账三项一起通过。
- 显式计划回放尝试提前写入和只用说明文字退出。一次正式确认后启动任务，交付文件符合预期，账本只有一次已提交写入。重启回放在没有活动 Run 时拒绝再次写入，并核对文件修改时间不变。

- 设置 `DSH_SNAPSHOT=replay` 后执行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts`，21 项通过，包括正式拒绝后无任务、无 Run、无落盘。1 项在点击插件按钮时超时。追加 `-t "previews a project node"` 单独复跑，1 项通过。
- `pnpm run build` 最终 10 项通过。一次并行构建中断，改为单 worker 后通过。`pnpm run verify-client-ui-i18n`、`pnpm run verify-config-catalog` 和五对改动 README 配对通过。
- `pnpm run doc-sync` 在检查包路径时中断。CLI 帮助中的 ACP 进程超时，单独重试仍失败，再次运行 `pnpm run verify-cli-help` 后 7 页通过。另有 Markdown 链接、翻译配对、持久化目录及类型历史、仓库引用和用语失败。已去除本页新增的提交短哈希引用。

## 历史验证

## 与工作台合流后的回放

2026-12-12 在 Windows 运行 `pnpm run build`，10 项通过。设置 `DSH_SNAPSHOT=replay`，运行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-workbench.e2e.ts`，4 个文件、29 项通过。没有向真实模型提交提示。M5 仍为 0/18。

## 2026-12-14 过期提案

基于 PR #137 合入后的主分支。主会话在模型步骤开始前记录项目计划修订，按调用所属轮次、步骤和修订核对。没有计划时修订为 0。过期请求不能替换计划或触发强制关闭子任务。重复回放已接受的调用仍返回原结果。该轮仅检查模型步骤开始时的修订。

- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts` 两个文件共 143 项通过。包含同一调用重放、修订更新、拒绝前不触发子任务关闭及成员 Run 仍在运行。
- 设置 DSH_SNAPSHOT=replay，运行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'keeps the newer plan|answers a project clarification'`。首次复用上一版 Host 产物，旧请求覆盖了新计划，1 失败、1 通过。重新构建后 2 通过、18 未选中。审计包含 plan.rejected 和 review-against-current-plan，下一次模型请求可见拒绝原因。
- pnpm run build 10 项通过，0 失败，0 跳过。两对 README 配对通过。gen-cordis-api 和 gen-doc-graphs 未产生文件差异。
- DSH_SNAPSHOT=replay 下运行 pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts，20 项全部通过，耗时 251.89 秒。覆盖项目问询、计划竞争、运行上限、审批、暂停和重启恢复。
- doc-sync 内 CLI help reference 通过，耗时 29.53 秒。根目录失效的 Vue 链接阻塞文档站构建，pnpm --dir website run build 单独通过。全量 Markdown 链接检查仍报告缺失的工作流文件。
