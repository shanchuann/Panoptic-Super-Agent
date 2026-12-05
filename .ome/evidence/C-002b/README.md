# C-002b 工作台真实接线验证记录

本地分支 `codex/workbench-1b`，基线 `main@ad5b6c6b`。实现仍待验收，尚未提交或推送。

## 所有者逐次审批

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

浏览器使用 `DSH_SNAPSHOT=replay`。已知的快捷键颜色断言及全量并行超时未纳入本次工作台验证。M1 仍待产品浏览器批准和实际后台 Job 取消验证。M2–M5 尚未交付，价值基线未运行，工作台保持默认关闭。
