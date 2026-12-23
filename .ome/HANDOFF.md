# 交接说明

## 当前状态

2026-12-23，从 #155 后的 main 创建 `codex/pcs-router-recovery`。本轮实现与复验见 [A-001](evidence/A-001/recovery.md)、[U-005](evidence/U-005/inspection.md)。重开项目主会话后续接未开始的决定与单次交接。已有 Run 或主会话汇总回合且结果不明时阻塞，先核对收件箱与原会话。查证复用 read，Worker 可按绑定摘要读一个文件一次，写域为空。只有无法判断目的的窄类请求可调用一次模型辅助，建议不派发、不授权。

本轮已处理 PR #156 的五条最新评审问题，并补上双文件只读核对、带反引号产物 hash 证据、固定测试命令无参数暴露、只读沙箱和 Worker 测试 receipt 审计。受控测试只有在现有沙箱完整执行时才会执行。拒绝、缺少成功 receipt、取消、超时和非零退出均不能完成任务，普通 Worker 文本不能掩盖测试未执行。真实 provider 已从现有 `C:\Users\15375\.pcs` profile 运行 20 条非 M5 边界样本，19/20（95%，路由别名归一后）与规则一致。权限不清样本被模型判为 `refuse`，仍未自动派发，作为安全兜底差异保留在 [A-001 真实模型证据](evidence/A-001/real-model-boundary-2026-12-23.jsonl)。A-001/U-005 的真实模型门槛已满足，待 PR #156 合入后进入 Q-001 Standard。#146 保持独立草稿，外部 CLI 只读，P3 暂停，M5 0/18。

PR #156 最新评审新增的固定工具空参数、只读沙箱 receipt 和取消后审计缺口已修复。若 Vite 在只读沙箱中需要临时写入而无法启动，系统保持拒绝并将任务阻塞，不通过放宽写域解决。

PR #156 已合入 `main`。随后从合入后的 `main` 创建 `codex/q001-standard`，并接入 Q-001 Standard 的项目域记录、Worker 变更追踪、累计冻结差异、Find/Verify 调度、Rank/Report、主会话收口触发和客户端展示。真实 provider 合成缺陷评测因当前 CLI 缺少 `DEEPSEEK_API_KEY` 未能运行，不能把当前增量当作 Q-001 验收通过。

Q-001 Standard 当前增量已接入 Router 的 Worker 和主会话收口点。Worker Session 由 Router 在激活前显式登记到现有 `workspace-changes`，评审使用任务基线提交到轮末树的累计冻结差异。五个只读 Find lens 并行运行，并为每个候选启动独立 Verify。路径越界、差异截断、遗漏文件、不可读文件、模型失败和不确定结果都会写入项目域并阻塞。Rank/Report 结果保存到项目域，任务图和 BeUI 详情展示报告。`automaticCodeReview` 默认开启，关闭时跳过评审模型调用。真实 provider 合成缺陷评测因当前 CLI 缺少 `DEEPSEEK_API_KEY` 未能运行，Q-001 Standard 仍不能宣称验收完成。
PR #157 已创建并推送，GitHub `verify` 已通过，Devin Review 因 trial/credits 耗尽跳过完整评审，Copilot 因额度不足未完成评审。当前 PR 保持打开，未将缺失的外部评审当作通过，也未合入 main。

## 首版合入记录

2026-12-23，继 #140 和 #153 后，[#154](https://github.com/shanchuann/Panoptic-Super-Agent/pull/154) 已合入；合入提交及交接文档提交前的 main HEAD 为 `cc711a7b90973e5e098c7f8f14bf50c42707e782`。#154 已处理五条初审和两条复审意见，验证与失败复跑见 [A-001](evidence/A-001/README.md) 和 [U-005](evidence/U-005/README.md)。主检出 D:/Code/SuperAgent 已快进；从最新 main 另开工作分支。pcs-p002 和 pcs-skills 已从 Git 注销，Windows 删除时报错，两个目录仍有残留。已清理本轮临时日志与说明，按测试路径复核无匹配进程和监听端口。设计工作树 SuperAgent-design-v2（69999041）与 #146 草稿分支（112d844c）保留。未改动旧检出：workbench-m2、workbench-permissions、pcs-npm-pr98、SuperAgent-workbench-design、SuperAgent-workbench-mvp 有本地改动，其中 pcs-npm-pr98 有一个本地提交。

PR #134 已合入 main。团队群聊、Lead 与成员会话切换和审批反馈的验收见 [工作台对话与审批收尾](evidence/C-002c/workbench-chat.md)。

依据 DEC-40，PCS Web 使用[统一入口和路由](evidence/C-001/pcs-router.md)。项目主 composer 已支持 Lead 与活动成员寻址；Lead 和成员之间可以通信，成员间直发会拒绝并写入项目审计。M4 本地验收已完成：Host 阻止重叠写域任务同时进入进行中状态，并为拒绝写入项目审计；C-002c 八项判据的证据交叉表见 [最终验收](evidence/C-002c/final-acceptance.md)，M4 测试与门禁结果见 [M4 写域治理验证](evidence/C-002c/m4-write-scope.md)。PR #126 已合入 main（`b13bfea2`）。M5 的具体方案、提示词、命令与随机顺序见 [预注册方案](evidence/C-002a/M5-preregistration.md)；基线检查见 [命令输出](evidence/C-002a/M5-command-baseline.txt)。隔离 Host 预检和零请求 dry run 均通过；每轮独立重建。正式驱动尚未验收，未发出试验提示。见 [M5 启动前检查](evidence/C-002a/m5-preflight-2026-12-10.md)。此前交付的权限、项目守卫与恢复验收见 [权限验收](evidence/C-002c/permissions.md)、[M2 验证记录](evidence/C-002c/m2-owner-commands.md) 和 [C-002b 复现与验证](evidence/C-002b/README.md)。

主分支合并 PR #99 后已有独立 PCS 工作区和既有会话适配。P-001 第二增量提供持久化任务、Run、产物版本和审计，保留既有主会话与会话格式。读取 [P-001 证据](evidence/P-001/README.md) 核对验证状态；书架和搜索只在 `codex/web-shelf-search` 分支。

P-001 的 PR #101 与 P-003 的 PR #102 已依序合入主分支。回合收口、账本与恢复见 [P-003 验收记录](evidence/P-003/README.md)。U-003 和 U-001 的图谱状态增量合用项目投影，证据见 [看板验收](evidence/U-003/README.md)。

U-001b 已随 PR #110 合入主分支。从左栏打开当前项目收件箱。原五类事项与看板共用待处理计数和任务详情。图谱、时间线、看板和收件箱使用同一个视图状态。检查命令和浏览器记录见 [收件箱验收](evidence/U-001b/README.md)。

P-004 修复首次从左栏新建项目后主输入框不可用。书架和左栏均可在项目图谱直接发送首条消息。复现、定位及验证见 [P-004 验收](evidence/P-004/after.md)。

P-005 将模型步数、墙钟时长和尝试上限接入项目执行。超限停止保留检查点和产物，收件箱详情显示原因。部署默认值及继承规则见 [运行守卫](contracts/agent-runtime.md#项目运行守卫)。

## v1.2 设计记录

- [ADR-0010](../docs/adr/ADR-0010-runtime-loops-and-execution-ledger.md)：三循环、执行账本、恢复、能力授权、可观测性、存储与延后项。
- [.ome/contracts](contracts/README.md)：项目状态、Agent Runtime、上下文装配、记忆生命周期、能力授权五份契约。
- [design/memory.md](design/memory.md)：作用域、有效性、保留与真实性分离。
- [design/context.md](design/context.md)：不可裁剪项与压缩保真。
- [design/tools.md](design/tools.md)：能力授权与审批矩阵。
- [DESIGN.md](DESIGN.md) 更新至 v1.2，增加三个运行循环与契约索引。
- [SPEC.md](SPEC.md) 增加 FR-25 至 FR-28。
- [PLAN.md](PLAN.md) 增加 P-003 执行账本与恢复、O-001 可观测性。
- [manual.pdf](manual/manual.pdf) 更新至 v1.2，二十五页。
- [README.md](../README.md) 重做版式，使用品牌图与架构图。

## 文件地图

| 路径 | 作用 | 状态 |
|---|---|---|
| .ome/DECISIONS.md | 决策登记 DEC-01 至 DEC-38 | 已确认 |
| .ome/BRIEF.md | 立项书 | v1.2 |
| .ome/SCOPE.md | 范围与模块 | v0.3，未签字 |
| .ome/SPEC.md | 需求 FR-01 至 FR-28 | v1.3 |
| .ome/PLAN.md | 任务图 | v0.5 |
| .ome/DESIGN.md | 总体设计 | v1.2 |
| .ome/contracts/ | 五份可执行契约 | 新增 |
| .ome/design/ | 十一份子系统设计 | v0.2 至 v0.3 |
| .ome/tasks/ | 十二张任务卡 | 持续更新 |
| .ome/manual/ | 说明书、图集与 PDF | v1.2 |
| docs/adr/ | ADR-0001 至 ADR-0010 | Accepted |

## 下一步

1. 先核对上方列出的判断恢复缺口，再按 [PLAN](PLAN.md) 推进。P-002 在 PR #140 中复用正式计划审阅。发生拒绝、取消、过期或重启中断时，重新提出新修订。退出计划模式只解除模式限制，不能替代确认。PCS Web 调用其他智能体已由维护者确认跑通，本轮未复测该链路。外部 CLI 仍保持只读，P3 暂停。见 [P-002 记录](evidence/P-002/README.md)。
2. M5 [执行前验证](evidence/C-002a/m5-preflight-2026-12-10.md#执行前验证)随 PR #128 合入。正式运行入口仍锁定，0/18；收到明确启动指令后，按预注册执行并独立记录放行结论。


## 接手规则

先读 [README.md](../README.md) 与 [DESIGN.md](DESIGN.md)，再读 [contracts](contracts/README.md) 与相关 ADR。改代码前确认写域与契约，改设计前先改 [DECISIONS.md](DECISIONS.md)。任何对外可见的行为变化都要留下测试或证据，没有证据的完成不算完成。
