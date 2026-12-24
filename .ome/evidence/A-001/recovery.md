# A-001 单次交接与重启恢复

2026-12-23 从 #155 合入后的 main 开始。设计基准为 `codex/design-super-agent-v2` 的 v2.1。沿用[首轮实现](README.md)的七类路由、单项目域和原生 spawn。判断证据见 [U-005](../U-005/inspection.md)。

2026-12-24 已按[独立评分和产品路径](provider.md)复验真实模型。以下为 #156 期间各次验证的历史记录。

## 恢复判据

所有者重新打开项目主会话时，Host 先核对已有回合和未结束 Run，再处理本会话的就绪任务与待汇总回执。项目任务的请求标识关联 Session 持久队列，项目域串行更新限制每项交接一次。没有后台扫描。未打开的项目不会唤醒。普通回答、局部修改和计划继续使用原队列，恢复范围是带任务的决定和单次 Worker 交接。

| 持久化位置 | 重开后的处理 | 首次恢复的脚本模型请求 |
|---|---|---:|
| 所有者答复已提交，未入队 | 用原请求标识和答复继续主会话 | 1 |
| 答复仍在持久队列 | 复用原消息标识，唤醒一次 | 1 |
| 主会话已建 Run，无结果 | 原 Run 中断，任务阻塞 | 0 |
| Worker 任务就绪，尚无 Run | 执行一次，主会话汇总 | 2 |
| 已建 Worker Run，无结果 | 阻塞，禁止重放 | 0 |
| 子回执已保存，主会话尚未领取 | 只汇总 | 1 |
| 已登记汇总回合，缺少结果 | 保存回执，阻塞待核对 | 0 |

[Host 回放](../../../apps/web/tests/project-conversation.e2e.ts)每个位置连续重开两次，原任务始终只有一个 Run，第二次重开零新增请求。排队夹具跳过一次正常销毁时的清空，以保留崩溃现场。另在临时独立 Vitest fork 中用相同 Web scaffold 创建四个项目，分别预置答复已保存、已入队、Worker 待启动、主 Run 已启动，刷新 Session 并写出项目及任务标识后对该 fork 执行 SIGKILL。首次进程报告 Worker exited unexpectedly。用原目录启动两个新进程，首次恢复 4 次模型请求，已启动的任务阻塞，第二次 0 次请求，两次核对通过。后者是本机补充试验，未作为默认自动化测试提交。未逐条指令注入故障，未模拟存储介质损坏。

## 权限和判断

没有显式文件的交接保持纯文本。文件交接只接受反引号标明的单个项目内源码，保留相对路径和 SHA-256，写域为空。单次读取走现有工具，启动、读取及结果返回均须通过守卫。文件内容变化、路径不符、重复读取和额外工具均不能扩权。审计依据由项目查证记录、Run、子会话工具结果和主会话回执组成。主会话汇总保持只读。暂停、继续、取消和上限仍由原有控制器负责。

明确路由不调用分类模型。只有目的不明且没有可核对引用的窄类请求可在检查预算内调用一次禁用工具的独立原生会话。结构化建议限定为分析或比较，记录会话、首选、备选、理由和置信度。建议只供判断，任何分数都不能授权或派发。真实 provider 使用现有 `C:\Users\15375\.pcs` profile 的 `opencode-go`，在隔离工作区完成 20 条非 M5 边界样本，原始逐条记录见 [real-model-boundary-2026-12-23.jsonl](real-model-boundary-2026-12-23.jsonl)，按 `local_direct_owner_edit` 与 `local` 归一后 19/20，准确率 95%。唯一偏差是权限不清且要求继续的样本被模型安全判为 `refuse`，仍未派发；规则继续保留“权限不清先自行查证，仍不能确定才待判断”的更细粒度兜底。脚本回放与真实模型结果分开。#146 仍为草稿，P3 暂停，M5 0/18。未启动 Q-001、外部 CLI 执行、端侧或云。

## 验证记录

```powershell
pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/core/tool-executor-ptc/tests/ptc.spec.ts packages/client/ui-user-questions/tests/plan-review-panel.client.spec.tsx packages/core/tools/tests/project-control.spec.ts packages/plan/plan-mode/tests/plan-mode.spec.ts packages/api/session-controller/tests/router.host.spec.ts packages/client/ui-workspace/tests/project-inbox packages/experimental/agent-team/tests/routers.spec.ts packages/api/workspace-controller/tests packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts
$env:DSH_SNAPSHOT='replay'
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-workbench.e2e.ts apps/web/tests/project-inbox.e2e.ts -t 'recovers a routed|checks named|advisory step|scopes a reviewer|keeps a judgment|resolves an explicit recorded|routes ambiguity|routes a single text|drains a cancelled Worker|opens five kinds|handles .* on an automatic plan|answers a project clarification|routes literal PTC|shows a project task from the enabled Host|recovers an operation interrupted|pauses and resumes the same Run|requires review only'
```

专项 16 个文件 555 项通过。Web 首轮 10/12，正常销毁清空队列与连续查证超时各 1 项。排队夹具修订后单项通过。查证改为先检查路径回执，定位到上一回合只读守卫仍拦截下一次 read，已在回合结束清除路由上下文。扩大回放 3 个文件选中 26 项通过，23 项按名称过滤。原有 Worker 测试改为等待主会话交付完成，子会话成功时任务仍在验收中。

#146 独立回归使用 `git archive` 导出该草稿的 workspace 源码和 `peers.spec.ts`。首次缺少该草稿依赖，接入本机同版本 `@modelcontextprotocol/client@2.4.0` 后 10/10。未合并草稿，未验证两条分支合并后的组合。

补充验证在 Worker 子会话检查 read 可用性并在调用前复核 Run 时长后执行。用上面的 Web 命令筛选 `scopes a reviewer|advisory step|checks named|routes ambiguity`，4/4 通过。子会话工具结果按顺序为越界读取拒绝、指定读取成功、建成员拒绝、审批拒绝、写入拒绝。未授予外部 CLI 能力。

## 本地门禁

- `pnpm run build:artifacts` 8/8、`pnpm run build:check` 2/2，`pnpm run build` 10/10。客户端文案 1230 个文件、Cordis API 125 个区域及三个改动包的中英文 README 配对通过。
- `pnpm run test:docs` 17/21。链接、配对、仓库引用、术语失败。`pnpm run doc-sync` 35/43，同四项以及事件图、CLI 帮助、持久化目录和类型历史失败。配置目录、导出 JSDoc、文档类型检查及站点构建通过。新证据中的提交短号已移除，单独复查仓库引用仍报历史记录。`pnpm run verify-cli-help` 单独复跑七页通过。
- 临时执行 `pnpm run gen-doc-graphs` 和 `pnpm run gen-persistence-catalog` 以核对差异。事件图缺既有 plan/project-approved 与旧声明行号，持久化清单仅源码行号漂移。生成后 `pnpm --silent run verify-persistence-changes --json` 报 65 个根与 18 份历史一致，changes 为空。没有 Session 格式或历史变更，本分支未纳入既有目录漂移。新增字段属于工作区项目记录，旧记录无需补写，不保证旧程序能读取新增的 Worker 工具值。
- `pnpm run verify-cordis-config` 在未改动的 apps/cli/tests/profiles/acp/cordis.yml 失败，Git 登记为符号链接，当前 Windows 检出 core.symlinks=false，读到路径文本。隔离导出暂存树，将该文件替换为链接目标原文，补齐本地依赖映射后检查器报告 299 份配置通过。首次隔离运行缺少依赖，第二次 pnpm 拒绝自动重新安装映射的依赖，检查器使用现有依赖完成。未更改工作树链接。`pnpm run lint` 因内存压力停止。仓库暂存配置 Oxlint 首轮三处样式已修复。类型感知 Oxlint 限十个改动文件，修复本轮新增三处后剩 27 处，报错行原文均存在于 main，未在隔离 main 全量复跑。未执行全量测试、真实模型请求或发布。

## 2026-12-23 收尾增量复验

Devin Review 的三个有效问题已修复。恢复现有队列时只唤醒持久消息，不删除再追加，因此保留后续普通提示的顺序。带反引号的已登记产物仍按摘要匹配自动回答。排队查证使用独立的 Host 文件读取能力，不受上一回合的文本响应守卫影响。专项 Host 4/4，Web 相关回放 4/4，类型检查 5/5，build:artifacts 8/8。

Worker 的受控测试能力只登记固定命令 `pnpm exec vitest run packages/api/session-controller/tests/router.host.spec.ts --maxWorkers=2`，Host 以无参数工具提供该命令，仅在任务明确要求聚焦项目测试、已有沙箱执行器且 Run 仍有效时登记 test 工具。执行显式使用 `mode=read-only`、当前项目根和 Worker Session 的沙箱策略，并要求结果回执同时带 `mode=read-only` 与 `enforcement=full`，不继承 Worker 写域或部署权限。固定工具再次严格拒绝任何参数。命令、退出码、标准输出摘要、标准错误摘要、耗时、超时、取消、沙箱模式和强制级别进入工具结果，同时以 `worker.test` 审计写入项目域。非白名单参数、拒绝、缺失回执、沙箱不完整、取消、超时和非零退出均不能完成任务。Vite 在某些只读沙箱中会尝试写入临时配置，导致测试启动被安全拒绝；这类环境保持阻塞并记录阻塞，不放宽权限。取消发生在测试 receipt 已保存但 Worker 尚未回复时，也会先补写 `worker.test` 审计。Web 回放覆盖了非白名单拒绝与普通 Worker 总结，任务保持阻塞未完成，未把拒绝当成成功。新增 `endRunBlocked` 原子写入，避免失败 Run 再次转阻塞时违反状态机。

跨文件查证回放读取 first.ts 与 second.ts，记录两个 SHA-256 和字面量核对结果，确认两者均包含 marker。带反引号的 `deliverable.txt` 产物即使不在源码扩展名白名单内，仍使用独立的 hash 比对证据自动决定。文件越界、敏感路径、写操作和 Shell 工具仍拒绝。明确拒绝测试不会登记 test 能力。工作区没有 DEEPSEEK_API_KEY、DEEPSEEK_BASE_URL 或其他已授权模型凭据，真实模型边界样本无法在本机发送，未将脚本模型结果冒充真实模型准确率，A-001 的真实模型 20 条样本门槛保持未验收。

## 2026-12-23 评审收口复验

修复 Devin Review 最新五条意见。`project_test` 改为无参数固定命令，Worker 从工具描述得到完整命令。执行前固定只读沙箱，执行后要求 `mode=read-only` 且 `enforcement=full`，并以 `worker.test` 审计保存一次尝试的 bounded receipt。Worker 的普通文本只有在成功的零退出测试 receipt 存在时才会进入成功交接。

新增三条 Web 回放 3/3 通过，完整 `project-conversation.e2e.ts` 43/43 通过。类型检查 5/5、build:artifacts 8/8、build:check 2/2 通过。真实模型边界样本 20 条已运行，19/20（95%，路由别名归一后）达到 A-001 门槛。模型的单条 `refuse` 偏差没有造成派发，已作为安全兜底差异留证。

## 2026-12-24 本地放行复核

使用已配置的 PCS Web 凭据引用完成[独立分诊和产品建议](provider.md)。复核时发现，旧记录中的规则标签没有调用产品函数。相同输入在修订前实际命中 8/20，修订后命中 20/20。真实模型不作别名归一，命中 17/20。测试未使用 M5 预注册输入。受控命令与跨文件检查见[只读查证](../U-005/inspection.md)。

| 检查 | 本机结果 |
|---|---|
| 上文 16 文件专项命令，附带 `--testTimeout=30000` | 559/559。之后增加两条分诊反例并单跑 `router.host.spec.ts`，修订前 8/10，修订后 10/10 |
| `pnpm exec vitest run --maxWorkers=1 packages/shell/pwsh-sandbox/tests/sandbox.spec.ts packages/shell/bash-sandbox/tests/sandbox.spec.ts packages/shell/shell/tests/service.spec.ts --testTimeout=30000` | Windows 载入两个文件，26 通过、2 跳过。仓库的 Windows 矩阵排除了 Bash 执行器，未在 POSIX 上实测 |
| 上文三文件 Web 命令去掉 `-t` | 先出现旧任务失败状态断言，52/53。修正断言后新增用例复跑 60/61，协作室取消轮询仍读到 ready。改为等待成员进入第二次请求和主持会话空闲，复跑 25/25，覆盖七个恢复点、回执、跨文件、取消和越权拒绝 |
| `pnpm exec vitest run --root <隔离导出目录> --maxWorkers=1 --testTimeout=60000 tests/peers.spec.ts` | 10/10。用 `git archive` 导出 #146 工作区包和对应测试，以本机依赖解析。仅指草稿独立结果 |
| `pnpm run doc-sync` | 初次 34/43。补齐目录与图后 37/43。单独修正 Agent 接口注释和四份英文 README 摘要，`verify-type-equiv` 518 对与 `verify-package-readme-summaries` 416 项通过 |
| `pnpm run test:docs` | 17/21。残留既有工作流文档链接、ADR 与 upstream 双语配对、历史提交引用和术语。未修改历史证据及冻结记录 |
| `pnpm run lint` | 全仓 134 条错误。触及文件中的 28 条报错原文均存在于本次分支基线，未在独立主线重新跑全仓。最后的聚焦调整由暂存规则和类型检查验证 |
| `pnpm run verify-persistence-changes` | 65 个根匹配 18 份历史记录。生成表修正源码定位，无会话格式变更 |

复跑过滤条件（上文三文件命令的 `-t` 参数）为 `shows a project task from the enabled Host|zero exit receipt|real partial Windows|changed, duplicate|compares the same exported|checks two named|outside the fixed|advisory step|checks named|does not grant|scopes a reviewer|recovers a routed|routes a single text|drains a cancelled Worker`。拒绝测试的旧断言期望任务失败，项目域实际以一次提交写入失败 Run 与阻塞任务。此处同时断言二者和唯一拒绝审计。

指定源码在派发后变化的故障注入先复现了「读取拒绝但任务进入验证」的问题。现在以子会话的成功 read 回执为必要条件，缺少回执就阻塞，不能仅凭文字宣告完成。用同一 Web 配置单跑 project-conversation.e2e.ts，过滤 `source digest changes|scopes a reviewer|compares the same exported|changed, duplicate|checks two named|outside the fixed|real partial Windows|routes a single text|drains a cancelled Worker`，9/9 通过。两份 20 行样本以当前 `triage(input, true)` 重算，结果与已存路由及理由逐条相同。

最终受影响代码的 `pnpm run build:artifacts` 8/8，随后 `pnpm run build:check` 2/2。类型检查由推送钩子执行。未宣称全仓通过。
