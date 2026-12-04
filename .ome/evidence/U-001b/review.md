# U-001b 评审验收

## 重试后的任务计数

重试将失败任务改为就绪，任务仍保留最近一次 Run 的引用。旧实现按该 Run 的历史状态再次归类，导致收件箱和看板继续计入该任务。Host 同时把旧 Run 选为下一步恢复对象。

中断类现在只由当前投影中的失败任务产生，Run 用于展示该任务的原因。Host 的恢复摘要排除已就绪的任务。测试保留重试后的 Run 引用，并分别检查 Host 摘要、Web 条目、左栏计数与看板计数。

## 计划替换后的恢复提示

计划替换会保留过去的任务和 Run，图谱只投影现行计划步骤及独立任务。旧实现会用没有对应投影任务的 Run 生成条目，并显示历史任务标识与恢复提示。

收件箱从现有任务投影派生条目，任务恢复提示也校验对应任务的当前状态。Host 在现行计划和独立任务中选出仍需恢复的尝试。未结算操作继续优先，已批准的核对结论仍可供后续对话读取。见 [DEC-36](../../DECISIONS.md)。

## 修复前复现

`pnpm exec vitest run packages/client/ui-workspace/tests/project-inbox.client.spec.ts packages/workspace/workspace/tests/workspace.spec.ts --maxWorkers 1` 共 137 项通过、7 项失败，失败覆盖历史 Run 被误归类、旧摘要未清除及最近可恢复任务未选中。

在未修复的 Web 构建上执行 `pnpm run test:web:built apps/web/tests/project-inbox.e2e.ts -t 'opens five kinds|drops superseded recovery' --maxWorkers 1`。重试后的条目持续可见，等待移除超时。替换计划后，中断分区仍有 1 条旧事项，期望为 0。

## 修复后复验

| 检查 | 结果 |
|---|---|
| `pnpm exec vitest run packages/client/ui-workspace/tests packages/workspace/workspace/tests packages/api/workspace-controller/tests --maxWorkers 1` | 733 项通过，覆盖失败状态、已重试、无主 Run、计划替换、独立暂停任务、待核对优先和保留已批准结论 |
| `pnpm run typecheck`、`pnpm run build`、`pnpm run build:check` | 分别 5、10、2 项通过 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-board.e2e.ts apps/web/tests/project-conversation.e2e.ts --maxWorkers 1` | 17 项通过，两个已知的工具栏位置断言失败 |
| `pnpm run test:gui --maxWorkers 3` | 11,901 项通过，7 项既有跳过，1 项文档预览 YAML 用例超时，耗时 620.13 秒 |

五类事项浏览器用例保留原断言，同时验证失败任务重试后在 2 秒内移除，侧栏和看板计数从 4 更新为 3。计划替换用例验证旧中断事项和旧恢复提示消失，新计划的阻塞项保留。既有的执行账本场景也验证了已批准的核对结论进入后续模型请求。

两条工具栏断言的实测位置仍为 841.5 和 807.5，期望为 842 和 808，与主分支对照一致。原断言继续保留，详见 [U-001b 基线](README.md#web-回归口径)。

全量 GUI 中，`markdown-body.client.spec.tsx` 的 `renders leading YAML frontmatter as fields instead of a heading` 在第 139 行等待字段渲染超时。该用例及其实现无改动。在合并前的 `main` 和本分支分别运行 `pnpm exec vitest run packages/client/ui-sidebar-documentpreview/tests/markdown-body.client.spec.tsx --maxWorkers 1`，两次均为 16 项通过。已按用例全名核对，7 个跳过项与原基线一致。
