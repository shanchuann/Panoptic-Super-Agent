# C-002b 工作台真实接线验证记录

交付分支为 `codex/workbench-1b`，以合入只读工作台 PR #118 的主分支为基线。下列浏览器审批和 Windows 取消记录来自 PR #120 的本地验收。

## 浏览器所有者审批与 Windows 取消验收

- [浏览器审批卡截图](owner-approval.png) · [点击批准与拒绝](logs/m1-browser-approval.txt)。从工作台打开成员只读历史，使用已有的审批卡。未批准前文件不存在；拒绝和超时的文件始终不存在。批准一次后原 Run 记录审批和写入，产物可在重启后下钻。项目审批审计记录成员会话、团队、Run 和所有者。
- [进程树原始输出](cancel-orphans.txt) · [Windows 定向复跑](logs/m1-process-passed.txt)。成员启动 PowerShell 并创建一个子 PowerShell，工具按超时转成后台 Job。所有者取消后，CIM 查询不再返回两个 PID，标记文件不存在。成员接收下一条消息，项目重开后 Run 保持 `cancelled`。
- 取消用例的[首次联合执行](logs/m1-process-first.txt)未取得 PID，[单独诊断](logs/m1-process-retry.txt)未取得工具结果。把 Lead 与成员的脚本分开后，定向回放通过。两次失败均保留原始结果。

## 所有者逐次审批的接线记录

Host 只对已开启工作台且核实为当前项目团队成员的操作发起逐次审批。项目守卫先阻止工作区外写入，再为符合条件的委派操作调用现有审批应答流程。普通委派继续使用 `approval/policy: never`，不更改会话格式。批准后的操作记录成员会话、团队、Run、审批人及批准记录。

首次复现中，委派的 `never` 策略在应答器之前拒绝了成员请求。接线后，Host 测试应答器收到唯一请求 `own-write`。批准前没有文件和操作账本记录。批准后验证文件内容、所有者、成员与 Run 归属、产物，以及重启时将未结束 Run 标为 `interrupted`。真实浏览器验证了重启后的工作台与产物显示。[首次拒绝](logs/member-approval.txt) · [最新回放](logs/web-host-approval-final.txt)

产品浏览器从工作台下钻成员时进入只读历史，现有 composer 区域在历史视图中隐藏。尝试在成员历史、返回工作台后及从子 Agent 侧栏进入审批均未通过。[成员历史](logs/web-owner-approval-retry.txt) · [返回工作台](logs/web-owner-approval-return.txt) · [子 Agent 侧栏](logs/web-owner-approval-sidebar.txt)

## 已验证的行为

真实 Host 测试通过工作台打开任务详情，核对执行人和项目账本，从 Lead 发出强制取消，经所有者批准后核对子 Run 原因 `cancelled`、子工作项关闭、父任务取消及界面更新。该用例没有启动后台 Job，不能作为实际子进程退出的证据。[浏览器记录](logs/web-host-approval-final.txt) · [Run 与账本截图](workbench-host.png)

默认关闭的看板、收件箱和项目主对话回归、旧 Team 会话读回、D3 结构化截断、所有者关闭后工作台状态、项目 Run 归属和审计各有对应测试。

| 命令 | 结果 |
|---|---|
| `pnpm run build` | [初版 10/10](logs/build.txt)。审批接线后的两次编译失败见 [测试类型](logs/build-member-approval.txt) 与 [Host 类型](logs/build-member-approval-final.txt)，修复后[复跑 10/10](logs/build-member-approval-retry.txt) |
| `pnpm run typecheck` | [最终复跑 5/5 通过](logs/typecheck-member-approval-final.txt) |
| `pnpm run verify-client-ui-i18n` | [1228 个源文件通过](logs/verify-client-ui-i18n-approval.txt) |
| `pnpm run verify-doc-budgets` | [7 篇文档通过](logs/verify-doc-budgets-approval.txt) |
| `pnpm run verify-persistence-changes` | [65 个根、18 条历史记录一致](logs/verify-persistence-changes-approval.txt) |
| `pnpm run gen-cordis-catalog`、`pnpm run verify-cordis-catalog` | [首次缺少类型归属](logs/gen-cordis-catalog-approval.txt)，[补类型后的检查发现服务分区缺失](logs/gen-cordis-catalog-final.txt)，补齐后[生成](logs/gen-cordis-catalog-retry.txt)并[验证 125 项](logs/verify-cordis-catalog-final.txt) |
| `pnpm run verify-translation-pairing`（指定本次影响的文档） | [9 对通过](logs/workbench-doc-pairing-final.txt) |
| `pnpm run verify-md-links` | [全仓检查失败](logs/workbench-md-links-final.txt)，58 条失效链接均来自本次未改动的文档 |
| 审批与普通委派专项 Vitest | [4 个文件，61/61 通过](logs/delegation-policy-approval-regression.txt) |
| `pnpm exec vitest run packages/workspace/workspace packages/experimental/agent-team packages/client/ui-workspace --maxWorkers=4` | [753/753 通过](logs/focused.txt) |
| `pnpm exec vitest run packages/api/session-controller packages/workspace/workspace packages/experimental/agent-team` | [首轮 1247 通过、2 失败、1 跳过](logs/host-initial.txt)，[两个失败文件单 worker 复验为 43 通过、1 失败、1 跳过](logs/host-retry.txt)，剩余失败为 Windows 创建符号链接的 `EPERM` |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts` | [两个既有场景先通过 2/2](logs/web-closure.txt)；[新增账本断言首次失败](logs/web-first.txt)，修复浏览器依赖声明后，[2 通过、1 失败](logs/web.txt)。[单独复现](logs/member-approval.txt)定位到委派审批策略。[Host 应答后 3/3](logs/web-host-approval-recovery.txt)，最终构建[复跑 3/3](logs/web-host-approval-final.txt) |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-board.e2e.ts` | [关闭开关，1/1](logs/project-board-approval-regression.txt) |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-inbox.e2e.ts` | [关闭开关，3/3](logs/project-inbox-approval-regression.txt) |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts` | [关闭开关，18/18](logs/project-conversation-approval-regression.txt) |

浏览器使用 `DSH_SNAPSHOT=replay`。已知的快捷键颜色断言及全量并行超时未纳入本次工作台验证。M2–M5 尚未交付，价值基线未运行，工作台保持默认关闭。

## M1 浏览器与取消验收复跑

在 Windows 上以单 worker 执行完整构建和类型检查，避免同时运行多个重型编译。每个浏览器文件使用 `DSH_SNAPSHOT=replay` 和 `--maxWorkers=1` 单独运行。

| 命令 | 结果 |
|---|---|
| `pnpm run build` | [并行挂起与旧启动器路径](build-hang.txt)，[串行复跑 10/10](logs/m1-final-build.txt) |
| `pnpm run typecheck` | [5/5](logs/m1-final-typecheck.txt) |
| `pnpm run verify-client-ui-i18n`、`pnpm run verify-doc-budgets` | [1,228 个客户端源文件](logs/m1-final-i18n.txt)、[7 篇预算文档](logs/m1-final-doc-budgets.txt) |
| `pnpm exec vitest run --maxWorkers=1 packages/api/session-controller packages/workspace/workspace packages/experimental/agent-team` | [1,219 通过、1 跳过、1 失败](logs/m1-final-host-unit.txt)。原有媒体引用用例在本机创建软链接时遇到 `EPERM` |
| `pnpm exec vitest run --maxWorkers=1 packages/client/ui-workspace packages/client/ui-approval packages/interaction/user-approval packages/subagent/subagent/tests/control.spec.ts` | [首次 625 通过、1 失败](logs/m1-final-client-unit.txt)。把会话 Remote 依赖限制在工作台记录读取后，[原失败文件 34/34](logs/m1-final-workspace-registration-retry.txt)，[整组复跑 626/626](logs/m1-final-client-unit-retry.txt) |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts` | [4/4](logs/m1-final-project-workbench.txt)，包括批准、拒绝、超时和取消后的回复与重启 |
| 同一浏览器命令分别运行 `project-board.e2e.ts`、`project-inbox.e2e.ts`、`project-conversation.e2e.ts` | 关闭开关后，[看板 1/1](logs/m1-final-project-board.txt)、[收件箱 3/3](logs/m1-final-project-inbox.txt)、[项目主对话 18/18](logs/m1-final-project-conversation.txt) |

修复工作区视图的依赖后，[完整构建 10/10](logs/m1-merge-build.txt)，[类型检查 5/5](logs/m1-merge-typecheck.txt)。同组浏览器命令复跑为[工作台 4/4](logs/m1-merge-project-workbench.txt)、[看板 1/1](logs/m1-merge-project-board.txt)、[收件箱 3/3](logs/m1-merge-project-inbox.txt)和[项目主对话 18/18](logs/m1-merge-project-conversation.txt)。[审批截图](owner-approval.png)与[进程树](cancel-orphans.txt)来自这次复跑。

串行 `pnpm run doc-sync` [初次完整输出](logs/m1-final-doc-sync.txt)为 31 通过、12 失败，诊断标题按仓库文本规则省略一行。工作台相关的 [图谱](logs/m1-final-doc-graphs-verify.txt)、[Host 目录](logs/m1-final-doc-catalog-verify.txt)、[Client 目录](logs/m1-final-doc-inspect-catalog-verify.txt)、[工具目录](logs/m1-final-doc-verify-tool-catalog.txt)、[导出 JSDoc](logs/m1-final-doc-verify-export-jsdoc.txt)、[持久化目录](logs/m1-final-doc-verify-persistence-catalog.txt)、[类型历史](logs/m1-final-doc-verify-persistence-changes.txt)、[格式索引](logs/m1-final-doc-format-references.txt)和[改动文档配对](logs/m1-final-doc-changed-pairs.txt)均在修订后通过定向复验。[工作台投影测试](logs/m1-final-workbench-projection.txt)复跑 2/2。旧失效链接、旧 ADR 配对和语料规则遗留项未计为通过。

## #120 评审修复复跑

项目先校验父任务命令，再停止子任务。改派先校验新执行者与尝试上限，在同一次项目写入中结束旧 Run 和创建新 Run。重启对账后，仍开放的团队任务可释放或改派，旧 Run 保留中断原因。

| 命令 | 结果 |
|---|---|
| `DSH_GATE_CONCURRENCY=1 pnpm run build` | [10/10](logs/review-build.txt) |
| `pnpm exec vitest run --maxWorkers=1 packages/workspace/workspace/tests/workspace.spec.ts` | [137/137](logs/review-workspace.txt)，含父任务预检、执行者忙碌与两条重启恢复用例 |
| `pnpm run verify-translation-pairing packages/api/session-controller/README.md packages/workspace/workspace/README.md` | [2/2](logs/review-pairing.txt) |
| `DSH_SNAPSHOT=replay`，分别执行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/<文件>.e2e.ts` | [工作台 4/4](logs/review-project-workbench.txt)，关闭开关后 [看板 1/1](logs/review-project-board.txt)、[收件箱 3/3](logs/review-project-inbox.txt)、[主对话 18/18](logs/review-project-conversation.txt) |
| `pnpm run gen-cordis-catalog`、`pnpm run verify-cordis-catalog` | doc-sync 初跑发现 Host 目录过期，[重建 1 个生成文件](logs/review-catalog-generate.txt)，[125 项复验通过](logs/review-catalog.txt) |
