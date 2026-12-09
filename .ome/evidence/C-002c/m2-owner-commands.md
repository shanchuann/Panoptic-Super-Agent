# M2 所有者命令

- 验证基点为 PR #122 合入后的主分支，Windows，Host 启用实验工作台。浏览器测试使用脚本模型和原生子会话。
- `pnpm exec vitest run packages/api/workspace-controller packages/client/ui-workspace packages/workspace/workspace packages/experimental/agent-team` 通过 28 个文件、835 条。首次运行 834 条通过，1 条因测试重复注册 Workspace Controller 失败。复跑使用调用方上下文中的现有服务。
- `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t 'lets a project owner'` 在 `DSH_SNAPSHOT=replay` 下通过。界面创建研究员和评审者，拒绝未确认的完全权限。会话头确认原生父子关系，模型请求包含角色说明、read 和 team_task_update。派工映射项目父任务，任务详情显示评审者 Run。Host 的所有者消息进入事件流，非团队目标被拒绝并审计。
- 浏览器复跑修正了三个断言，分别读取已卸载成员的持久化会话头，等待指定成员的实际模型请求，以及匹配任务详情中的执行者标签。
- `pnpm run build` 通过 10/10，后续 `pnpm run build:artifacts` 和 `pnpm run build:check` 分别通过 8/8 和 2/2。首次 typecheck 的 Client 聚合检查缺少 teamCommand 的测试替身，已补齐。
- `pnpm run verify-client-ui-i18n` 检查 1,229 个源文件，`pnpm run verify-doc-budgets` 检查 7 份文档。

[任务详情截图](m2-assignment.png)

完整单 worker 回放合并运行工作台、看板、收件箱和项目对话，27 条通过，1 条失败。失败发生在既有 Windows 取消用例等待父子进程 PID 阶段。默认关闭的三个文件共 22 条通过。

最终 `pnpm run typecheck` 通过 5/5，`pnpm run build` 通过 10/10。`pnpm run lint` 复跑仍报告 111 条错误和 1 条警告，逐条比对位置，均在本次改动行之外。

`DSH_SNAPSHOT=replay` 下单独复跑工作台文件，5 条通过，1 条失败。取消用例在读取父子进程 PID 前超时。改用后台作业输出读取 PID 的诊断运行也超时，随后恢复了原用例。独立执行 Windows PowerShell 与 PowerShell 7 的最小输出命令，各等待 10 秒后均超时且无输出。本轮因此未能复验本机的进程清理结果。浏览器批准、拒绝、超时与此前通过的 Windows 取消证据见 [M1 验收](../C-002b/README.md)。

2026-12-06 复验采用真实 Node 父子进程。取消前两者均存活，取消后两者信号零均返回 `ESRCH`，心跳在两个周期内保持 26 字节。Run 与任务为 `cancelled`，取消入账，成员能回复下一条消息，重启后 Run 状态保持。见 [进程原始输出](m2-node-cancel-orphans.txt)、[定向复跑](m2-node-cancel-replay.txt)、[首次失败](m2-powershell-replay-failure.txt)及 [PowerShell 诊断](powershell-timeout.md)。

`DSH_SNAPSHOT=replay` 下执行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts`，复跑 6/6，退出码 0。见 [完整回放输出](m2-workbench-replay.txt)。扩展专项测试通过 1,765 条，跳过 1 条。另有 1 条因 Windows 符号链接 `EPERM` 失败，路径为 `packages/api/session-controller/tests/media-references.host.spec.ts`。

评审修订覆盖四项。角色说明中的模板符号原样送入原生成员的系统提示。工作台提供者必须支持续跑，配置有误时会在占用成员名额前拒绝并入审计。Team 和 Workspace 共用打包后的命令错误类型，已有活跃 Run 时新派工留在待处理状态。显式验收条件保存到现有项目任务字段，工作台、看板和成员通知从同一次派工取得该条件。

首次构建发现严格可选类型错误，修正后最终构建 10/10。受影响包的 28 个测试文件共通过 835 条。首次浏览器定向测试发现工作台弹窗缺少验收条件，补齐后四文件回放通过 27/28，其中默认关闭的三个文件通过 22/22，唯一失败为所有者验收用例的忙碌 Run 前置未成立。定向复跑逐步改用项目域建立可观测的活跃 Run 并等待建成员提交完成，最终所有者用例 1/1。原始输出见同目录 `m2-review-build-first.txt`、`m2-review-build.txt`、`m2-review-packages.txt` 和 `m2-review-workbench-*.txt`。

第二轮评审：未能立即派给忙碌成员的任务保留在待领取状态。成员查看任务时，团队从同一项目任务读取验收条件；派工通知与团队任务工具使用同一描述，会话格式不变。

首次完整回放为 5/6，失败在下一轮模型请求中的验收条件断言。读取成员会话确认了夹具的固定回复序列被 Lead 的请求提前消耗。改用按目标会话和消息匹配的脚本后，首次定向复跑暴露了旧夹具依赖意外失败来结束 Run 的问题。最终用真实派工 Run 验证忙碌拒绝并通过团队命令释放，再检查评审者会话实际保存的 team_task_get 结果：定向回放 1/1，完整单 worker 回放 6/6。

命令和原始输出：[构建 10/10](m2-review2-build.txt)、[Team 和 Workspace 219/219](m2-review2-packages.txt)、[首次完整回放](m2-review2-web.txt)、[首次定向复跑](m2-review2-focused-first.txt)、[Run 前置失败](m2-review2-focused-run.txt)、[定向回放通过](m2-review2-focused.txt)、[完整回放通过](m2-review2-web-passed.txt)。
第三轮评审：任务工具通过独立的 `acceptanceCriteria` 字段返回项目验收条件。成员可编辑任务描述。派工通知分段显示描述与条件。浏览器回放覆盖忙碌时保留待办，成员再次收到消息后读取、领取、编辑和重读；修订号为 3，描述仅包含修改后的详情，验收条件只有一份。

含本轮变更的首次构建因类型字段位置错误失败，修正后 Host 和 Client 产物全部构建完成，聚合检查发现夹具使用了未标记的工具调用 ID。修正类型后单独复跑聚合检查。浏览器定向测试首次失败在通知断言，修正文本读取并使用更新后的构建产物后通过 1/1。完整工作台单 worker 回放通过 6/6，Team、Team tools 和 Workspace 专项通过 250/250。

原始输出：[首次构建](m2-review3-build-first.txt)、[聚合类型失败](m2-review3-build-aggregate-first.txt)、[首次定向回放](m2-review3-focused-first.txt)、[定向回放通过](m2-review3-focused-passed.txt)、[完整回放通过](m2-review3-web-passed.txt)、[包测试](m2-review3-packages.txt)。
