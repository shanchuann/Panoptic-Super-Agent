# P-002 主对话问询和计划审阅

在项目主对话输入 `/plan` 和任务说明。模型提问后，直接在输入区选择答案并提交。计划审阅在同一位置等待决定。回答和审阅保存在会话中。文件写入仍受现有权限和项目操作账本约束。

## 验收路径

运行 `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t "answers a project clarification"`。用例用脚本化模型驱动真实浏览器、Host 和临时工作区，避免调用外部模型。

- 问询和计划审阅出现时均没有额外的项目操作审批卡。点选纯文本并提交，后续请求包含该答案。
- 等待审阅时，脚本尚未请求建立项目计划或写入文件。点击批准后脚本提出任务并写入文件。文件内容与约定一致，账本仅有一次已提交的写入。

## 适用范围

此场景验证卡片点击和交互记录。它没有覆盖模型提前写入的情况。正式计划与用户确认的版本绑定、提前写入拦截和 PTC 嵌套调用测试列入[下一阶段](../../PLAN.md)。在这些判据通过前，不能将计划模式作为只读权限保证。

## 与工作台合流后的回放

2026-12-12 在 Windows 运行 `pnpm run build`，10 项通过。设置 `DSH_SNAPSHOT=replay`，运行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-workbench.e2e.ts`，4 个文件、29 项通过。没有向真实模型提交提示。M5 仍为 0/18。

## 2026-12-14 过期提案

基于 PR #137 合入后的主分支。主会话在模型步骤开始前记录项目计划修订，按调用所属轮次、步骤和修订核对。没有计划时修订为 0。过期请求不能替换计划或触发强制关闭子任务。重复回放已接受的调用仍返回原结果。核对范围限于本次模型步骤，跨步骤的用户确认绑定和 PTC 嵌套写入限制仍待验收。

- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts` 两个文件共 143 项通过。包含同一调用重放、修订更新、拒绝前不触发子任务关闭及成员 Run 仍在运行。
- 设置 DSH_SNAPSHOT=replay，运行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'keeps the newer plan|answers a project clarification'`。首次复用上一版 Host 产物，旧请求覆盖了新计划，1 失败、1 通过。重新构建后 2 通过、18 未选中。审计包含 plan.rejected 和 review-against-current-plan，下一次模型请求可见拒绝原因。
- pnpm run build 10 项通过，0 失败，0 跳过。两对 README 配对通过。gen-cordis-api 和 gen-doc-graphs 未产生文件差异。
- DSH_SNAPSHOT=replay 下运行 pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts，20 项全部通过，耗时 251.89 秒。覆盖项目问询、计划竞争、运行上限、审批、暂停和重启恢复。
- doc-sync 内 CLI help reference 通过，耗时 29.53 秒。根目录失效的 Vue 链接阻塞文档站构建，pnpm --dir website run build 单独通过。全量 Markdown 链接检查仍报告缺失的工作流文件。
