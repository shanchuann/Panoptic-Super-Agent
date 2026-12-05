# P-005 运行守卫验收

测试环境为 Windows，时间为 2026-12-04。开工时 [P-004](https://github.com/shanchuann/Panoptic-Super-Agent/pull/112) 等待合并。P-005 以该 PR 的头提交为基线。

## 配置和判定

| 配置 | 默认值 | 任务覆盖 | 判定 |
|---|---:|---|---|
| `workspace.maxStepsPerRun` | 64 | `limits.steps` | 模型请求前判断是否还可开始一步。获准步骤和检查点同时保存 |
| `workspace.maxRunDurationMs` | 1,800,000 ms | `limits.durationMs` | 从 Run 启动起算，超过上限后在下一次模型步骤或工具执行前停止 |
| `workspace.maxRetriesPerTask` | 3 | `limits.attempts` | 按任务标识累计所有 Run，首次启动计入。恢复暂停的同一 Run 沿用原计数 |

| 场景 | 验收条件 |
|---|---|
| 步数到限 | 第 2 个步骤获准，第 3 个被拒。Run 为 `limit_stopped`，Task 为 `failed`。两条审计与状态同写，回合结算保留终态 |
| 时长到限 | 注入时钟检查恰好到限和超过 1 ms。模型边界与工具边界分别触发 `duration-limit`，工具不下发 |
| 重启恢复 | 恢复暂停的同一 Run。继续计算剩余步骤，从原起始时间计算墙钟，尝试次数不增加 |
| 重试预算用尽 | 有剩余预算时开启下一次尝试。耗尽后拒绝重试和新建 Run，返回 `retry-limit-reached` |
| 项目恢复与收件箱 | 下一次请求保留最后工具检查点、已获准步骤和产物数量。收件箱与详情显示对应停止原因 |

任务局部限制优先于 Workspace 部署默认值。批准中的待核对操作保持最高恢复优先级。时长检查在执行边界发生，正在运行的单个工具继续由工具自身的超时策略负责。

## 基线

在 #112 的未修改源码上运行 `pnpm run test:gui --maxWorkers 3`。结果为 11,901 项通过、1 项失败、7 项跳过，耗时 694.14 秒。唯一失败是 `markdown-body.client.spec.tsx:139` 中的 `renders leading YAML frontmatter as fields instead of a heading`，错误为 `Timed out in waitUntil!`。该文件以 `--maxWorkers 1` 单独复跑，16 项全部通过。

包含 Workspace、Session Controller、Workspace Controller 和工作区客户端的首次聚焦运行有 1,745 项通过、1 项跳过、1 项失败。失败发生在 `media-references.host.spec.ts:205`，Windows 拒绝创建测试用文件符号链接并返回 `EPERM`。在 #112 的未修改源码上以同名用例单跑，复现相同错误。

## 运行与恢复记录

无密钥浏览器场景将步数和总尝试次数都配置为 2。第一次尝试在第 3 个拟执行步骤前停止。此前任务已读到测试文件并登记 1 个产物。Run 保存 `limit_stopped`、`step-limit` 和 `steps: 2`，任务保存 `failed`。最后一个工具结果保留事件序号，审计末尾记录 `run.ended` 和 `task.state_changed`，两条原因均为 `step-limit`。收件箱显示 1 条中断事项，任务详情显示 `Model step limit reached`。

随后模型请求读取到 `admittedSteps: 2`、`retainedArtifacts: 1` 与 `retry-task-after-inspection`。第二次尝试正常启动，到限后再次停止。再请求时恢复提示变为 `inspect-attempt-limit`，重试工具返回 `retry-limit-reached`，存储仍只有两个 Run。两次停止的回合日志均为钩子取消 `project-limit`。

| 局部复验 | 结果 |
|---|---|
| `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/api/workspace-controller/tests --maxWorkers 1` | 7 个文件、206 项通过，15.58 秒 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-conversation.e2e.ts -t 'stops a project at its step limit' --maxWorkers 1` | 选中的 1 项通过，51.95 秒 |
| `pnpm run verify-client-ui-i18n` | 1,225 个客户端源文件通过 |
| `pnpm --silent run verify-persistence-changes --json` | 65 个 Session 持久化类型根与 17 份记录匹配 |

四个 Web 文件共运行 22 项，首轮 20 项通过，另两项完成聚焦复验。慢关闭用例曾在等待回合收口时超时。原夹具在看到 PowerShell 已转为后台任务后立刻取消，下一次模型请求可能尚未进入阻塞。加入模型已进入阻塞的确认点后，前台、转后台及慢关闭三项全部通过。节点历史用例点击工具栏的插件按钮时复现 P-004 的已知超时，按原断言单独复跑通过。

## 全量 GUI

| 检出 | 通过 | 失败 | 跳过 | 耗时 |
|---|---:|---:|---:|---:|
| #112 基线 | 11,901 | 1 | 7 | 694.14 秒 |
| P-005 运行守卫 | 11,901 | 1 | 7 | 865.33 秒 |

命令为 `pnpm run test:gui --maxWorkers 3`。两轮的唯一失败均为同一 YAML 文档预览等待超时，按用例全名核对的跳过名单一致。P-005 单独复跑同一文件，16 项全部通过，耗时 22.73 秒。

`pnpm install --frozen-lockfile` 在 Windows 通过，387 个工作区依赖均已就绪。

## 构建与文档

`pnpm run build` 的 10 个门禁全部通过，耗时 279.03 秒。`pnpm run typecheck` 的 5 个门禁全部通过，耗时 25.06 秒。`pnpm run build:check` 的 2 个门禁全部通过，耗时 71.94 秒。

Workspace 配置目录、事件索引和 Cordis 插件清单均按项目源文件生成。`pnpm run verify-doc-graphs` 与 `pnpm run verify-plugin-packages` 复跑通过。全库 `doc-sync` 仍报告基线已有的 CLI 帮助超时、链接、双语配对、历史引用和术语检查问题。

## 提交顺序

1. 持久化计数与部署配置。
2. 模型步数与墙钟守卫。
3. 任务总尝试次数校验。
4. 恢复摘要、模型指引与停止原因。
5. 测试、验收记录、架构契约与生成索引。

初次提交后的边界修正见 [评审复验](review.md)。
