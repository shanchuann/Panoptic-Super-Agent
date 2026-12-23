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

## PR #140 评审复查

- 计划模式的进入和退出单独写入项目审计。退出模式不能批准或清除未决提案。已有暂停 Run 时，无法受理的修订不会撤销原确认或延长其有效期。强制关闭子任务要求当前工具调用自己的单次审批。选择“请求修改”会结束本轮，等待所有者反馈。
- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/core/tool-executor-ptc/tests/ptc.spec.ts packages/client/ui-user-questions/tests/plan-review-panel.client.spec.tsx packages/core/tools/tests/project-control.spec.ts`，317 项通过。加入 `packages/plan/plan-mode/tests/plan-mode.spec.ts` 后同一命令覆盖 6 个文件，384 项通过。检查预设隔离、任务暂停后继续、退出模式、PTC 内层审批和旧授权拦截。
- `$env:DSH_SNAPSHOT='replay';pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-workbench.e2e.ts -t 'handles .* on an automatic plan|answers a project clarification|routes literal PTC|shows a project task from the enabled Host|recovers an operation interrupted after dispatch|pauses and resumes the same Run'`，首轮 5 项通过、1 项失败。显式计划确认后未生成 handoff.txt，单独复跑两次仍失败。项目审计显示主会话批准后仍在计划模式。Web 预设隔离了计划服务，改用限定智能体的 Cordis 事件，确认后由原预设在下一步骤退出。相同命令复跑 6 项通过、24 项未选中。覆盖拒绝、请求修改后仅一次模型请求、显式确认后只提交一次写入、嵌套控制、强制关闭及暂停恢复。
- `pnpm run verify-cordis-api` 首次报告事件类型缺少文档归属。`pnpm run gen-cordis-api` 首次报告 plan 事件缺少页面映射。使用现有 Scoped 类型并映射到计划子系统后，生成 3 份更新，复查 125 项全部一致。`pnpm exec vitest run --maxWorkers=1 scripts/gen-cordis-catalog-partition.spec.ts` 10 项通过。三个包和计划子系统的 `pnpm run verify-translation-pairing` 检查通过。
- `pnpm run build` 第一次通过。更改退出通知后，第二次 10 项通过但 Windows 启动脚本报路径不存在，命令退出码为 1。依赖安装与接口目录生成完成后重跑，10 项通过，0 失败，0 跳过，退出码为 0。
- `$env:DSH_SNAPSHOT='replay';pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'recovers an operation interrupted'` 单独复查中断恢复。首次启动时 Web 产物仍在重建，3 项均在进入场景前失败。Web 构建完成后原命令复跑 3 项通过，覆盖派发前、派发后及提交后中断。

- 若 Host 在保存退出计划模式的会话事件后、写入项目审计前停止，重开时按主会话最后一条模式记录对账。重复打开不会为同一序号重复记账。上述 6 个文件复跑 385 项通过，`pnpm run build` 10 项通过。将两个浏览器文件的筛选条件 `recovers an operation interrupted after dispatch` 改为 `recovers an operation interrupted`，复跑 9 项通过，21 项未选中。
- 将正在使用的会话设为项目主会话时，Host 先等待会话保存，失败时拒绝使用缓冲区中的计划状态。`pnpm exec vitest run --maxWorkers=1 packages/api/session-controller/tests/project-run-guard.host.spec.ts` 11 项通过，包括保存失败时没有写入项目审计。`pnpm run build` 10 项通过，按上一条命令复跑浏览器，9 项通过、21 项未选中。
- 项目以主会话最大的 `plan/mode` 事件序号为准。先收到实时退出、再收到旧进入，或先收到实时进入、再收到旧退出，都不能让旧快照覆盖新状态。相同事件不重复记账。`pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/core/tool-executor-ptc/tests/ptc.spec.ts packages/client/ui-user-questions/tests/plan-review-panel.client.spec.tsx packages/core/tools/tests/project-control.spec.ts packages/plan/plan-mode/tests/plan-mode.spec.ts` 共 387 项通过。`pnpm run build` 10 项通过。上述两文件浏览器回放再次通过 9 项、21 项未选中。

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
