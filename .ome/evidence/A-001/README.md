# A-001 · 主会话分诊与单次交接

当前验收见[真实分诊](../A-001/provider.md)、[受控执行与恢复](../A-001/recovery.md)和[跨文件查证](../U-005/inspection.md)。以下保留首版证据与当时的能力范围。

起点：#140（fc6eee04）后合入 #153（3c96eb24），main 的两次 verify 成功。工作分支 codex/pcs-router-judgment。

## 实现与判据

- [Router](../../../packages/api/session-controller/src/router.ts) 在项目主会话受理所有者的普通纯文本队列请求。复用协作室的工作区角色词表，明确要求协作室才切换。含附件、会话中途 steer 和非项目会话保留原通道。
- [样本](../../../packages/api/session-controller/tests/router.host.spec.ts) 20/20：回答 3、局部修改 3、计划 3、单次交接 3、协作室 2、澄清 4、拒绝 2。固定双语例子，不是线上准确率。规则确定时不请求额外模型；不确定或没有唯一匹配时先查证，未引入模型分类器。
- [项目域](../../../packages/workspace/workspace/src/projects.ts) 把选择、排除的类别、原因与请求标识写入 router.selected。一次交接只创建一条原生 spawn Run，Worker 独立会话仅接收文本请求、角色、查证摘要与上限，工具白名单和写域均为空。Host 在子会话创建时限制工具并安装执行守卫。P-005 检查步数、时长，项目记录保留检查点。超时覆盖模型调用阻塞，暂停在步骤或交付边界生效，不冻结已发出的模型请求。
- [Web 用例](../../../apps/web/tests/project-conversation.e2e.ts) 使用真实 Host、脚本模型，验证隔离历史、拒绝文件和 shell、主会话拿到结果后仍拒绝写入、暂停时追加、继续、取消后释放 Agent。最终答复只读，Worker 结果在任务详情默认折叠。独立 peer 回归仅在 #146 检出完成，未合入该草稿。无真实模型调用或 M5 试验。
- 局限：首个常规 Worker 仅处理文本，尚无受审写入能力、模型辅助分诊或任意源码搜索。崩溃时中断尝试，不自动重放。尚未覆盖决定持久化与主对话入队之间崩溃的自动续接。Q-001 另行接入。见[判断收件箱](../U-005/README.md)。

## 本地验证

```powershell
pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/core/tool-executor-ptc/tests/ptc.spec.ts packages/client/ui-user-questions/tests/plan-review-panel.client.spec.tsx packages/core/tools/tests/project-control.spec.ts packages/plan/plan-mode/tests/plan-mode.spec.ts packages/api/session-controller/tests/router.host.spec.ts packages/client/ui-workspace/tests/project-inbox packages/experimental/agent-team/tests/routers.spec.ts packages/api/workspace-controller/tests packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts
# Test Files 16 passed (16); Tests 549 passed (549)
$env:DSH_SNAPSHOT='replay'
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-workbench.e2e.ts apps/web/tests/project-inbox.e2e.ts -t 'resolves an explicit recorded|routes ambiguity|routes a single text|drains a cancelled Worker|opens five kinds|handles .* on an automatic plan|answers a project clarification|routes literal PTC|shows a project task from the enabled Host|recovers an operation interrupted|pauses and resumes the same Run'
# Test Files 3 passed (3); Tests 14 passed | 23 skipped (37)
pnpm exec vitest run packages/api/session-controller/tests/router.host.spec.ts scripts/gen-cordis-catalog-partition.spec.ts
# Tests 12 passed (12)
pnpm run build
# run-gates: 10 passed, 0 failed, 0 skipped
pnpm run typecheck
# run-gates: 5 passed, 0 failed, 0 skipped
pnpm run verify-client-ui-i18n
pnpm run verify-doc-budgets
pnpm run verify-config-catalog
pnpm run verify-cordis-api
pnpm run verify-export-jsdoc
pnpm run verify-translation-pairing packages/api/session-controller/README.md packages/api/workspace-controller/README.md packages/workspace/workspace/README.md packages/experimental/agent-team/README.md packages/client/ui-workspace/README.md
pnpm run verify-translation-pairing docs/subsystems/session.md
pnpm run verify-translation-pairing docs/config-catalog.md
# 1230 client files, 7 budgeted docs, 3 config artifacts, 125 API regions, export JSDoc and named pairs passed.
# Separate checkout D:/Code/SuperAgent, #146:
pnpm exec vitest run packages/workspace/workspace/tests/peers.spec.ts
# Tests 10 passed (10)
```

首次类型检查发现编译清单漏项和异步守卫签名不符。首次专项 526/527，修正五类断言。初次 Web 三例一例通过，Worker 两例因直接访问未注入的服务失败，诊断复现后使用上下文按需取得服务并重建 Host，两例通过。扩大回放后 14 项通过。配置与 API 目录首次过期或缺类型归属，运行 pnpm run gen-config-catalog、pnpm run gen-cordis-api 后复查通过。JSDoc 首次缺返回类型，补注后通过。ESLint 无仓库配置，改用仓库 scripts/run-oxlint.ts，行长和分隔符修正后通过，分诊用例复跑 2/2。

## #154 评审复核（2026-12-23）

计划完成后，独立文本交接和判断可以启动，执行账本拒绝这类 Run 的写入。成功的助手回复回执结束文本任务，不占用待验收列表。排队中的计划以实际进入模型步骤的文本为准，删除或改为普通请求不会锁定项目。分诊区分收件人与正文，并保留禁止跳过审批的提醒。

复跑上列专项命令：16 个文件，552 项通过；复核 5 个重点用例通过。Web 沿用上列命令，在 -t 中追加 requires review only；构建前 12 项通过、3 项失败，另有一次等待 turn/end 超时。Host 重建后 14 项通过，判断收件箱等待输入框超时；单独以 -t 'routes ambiguity' 重跑通过。队列用例改用 Agent 空闲信号收尾，以 -t 'requires review only' 复跑通过。

pnpm run build 10/10；verify-doc-budgets、verify-export-jsdoc、verify-cordis-api、两包 README 定向 verify-translation-pairing 和仓库暂存配置 Oxlint 通过。全仓配对仍报未改动的 ADR-0001 至 0010 和 docs/upstream/README；完整类型感知 Oxlint 修正新增行后仍报 24 处本次修订前已有的诊断。

复审：沿用原任务请求标识的判断答复不再触发计划审阅；英文 an editor 按指定角色派发。Host 分诊与运行守卫 15/15，pnpm run build:artifacts、pnpm run build:check 通过。单 worker 回放判断答复后再交接、撤销、排队、待判断与独立 Worker，5/5 通过。
