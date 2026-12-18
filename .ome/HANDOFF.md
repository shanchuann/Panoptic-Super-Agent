# 交接说明

## 当前状态

PR #134 已合入 main。团队群聊、Lead 与成员会话切换和审批反馈的验收见 [工作台对话与审批收尾](evidence/C-002c/workbench-chat.md)。

2026-12-18：设计文档更新至 [DESIGN.md](DESIGN.md) v2.1（已确认 DEC-49 至 DEC-51：多智能体协作与 PCS 合并内核、分开界面，Lead 是协作室的主持席位）：常规模式为 Super Agent 双层架构（PCS 是 Router，Worker 是受控执行体），多智能体协作为显式模式，新增自动代码评审（参照 Claude Code 团队公开的 Find、Verify、Rank、Report 方案，用 PCS 自有 Worker 集成，DEC-47）与收件箱“待判断”（不确定先自行查证，仍不能解决才进收件箱；DEC-48），CNB、GitHub 工作流、飞书等端侧接入、外部触发与存算分离暂缓。新任务卡 A-001、Q-001、U-005、C-003 只是草案，尚未开工。当前实现盘查见 [PCS 当前能力盘查](evidence/design-v2/pcs-capability-audit-2026-12-18.md)。v2.1 范围收敛已确认，见 [lean-scope.md](design/lean-scope.md)；冻结或暂缓项按 [后置路线图](design/roadmap-after-v2.1.md) 的阶段 II 至 IV 规划（DEC-52）。见 [STATUS.md](STATUS.md)。

依据 DEC-40，PCS Web 使用[统一入口和路由](evidence/C-001/pcs-router.md)。项目主 composer 已支持 Lead 与活动成员寻址；Lead 和成员之间可以通信，成员间直发会拒绝并写入项目审计。M4 本地验收已完成：Host 阻止重叠写域任务同时进入进行中状态，并为拒绝写入项目审计；C-002c 八项判据的证据交叉表见 [最终验收](evidence/C-002c/final-acceptance.md)，M4 测试与门禁结果见 [M4 写域治理验证](evidence/C-002c/m4-write-scope.md)。PR #126 已合入 main（`b13bfea2`）。M5 的具体方案、提示词、命令与随机顺序见 [预注册方案](evidence/C-002a/M5-preregistration.md)；基线检查见 [命令输出](evidence/C-002a/M5-command-baseline.txt)。隔离 Host 预检和零请求 dry run 均通过；每轮独立重建。正式驱动尚未验收，未发出试验提示。见 [M5 启动前检查](evidence/C-002a/m5-preflight-2026-12-10.md)。此前交付的权限、项目守卫与恢复验收见 [权限验收](evidence/C-002c/permissions.md)、[M2 验证记录](evidence/C-002c/m2-owner-commands.md) 和 [C-002b 复现与验证](evidence/C-002b/README.md)。

主分支合并 PR #99 后已有独立 PCS 工作区和既有会话适配。P-001 第二增量提供持久化任务、Run、产物版本和审计，保留既有主会话与会话格式。读取 [P-001 证据](evidence/P-001/README.md) 核对验证状态；书架和搜索只在 `codex/web-shelf-search` 分支。

P-001 的 PR #101 与 P-003 的 PR #102 已依序合入主分支。回合收口、账本与恢复见 [P-003 验收记录](evidence/P-003/README.md)。U-003 和 U-001 的图谱状态增量合用项目投影，证据见 [看板验收](evidence/U-003/README.md)。

U-001b 已随 PR #110 合入主分支。从左栏打开当前项目收件箱。五类事项与看板共用待处理计数和任务详情。图谱、时间线、看板和收件箱使用同一个视图状态。检查命令和浏览器记录见 [收件箱验收](evidence/U-001b/README.md)。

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

1. [端侧下一阶段](PLAN.md)从统一入口交付后继续，优先统一显式计划模式与正式计划的审批语义。已交付范围见 [P-002 交互记录](evidence/P-002/README.md)。
2. M5 [执行前验证](evidence/C-002a/m5-preflight-2026-12-10.md#执行前验证)随 PR #128 合入。正式运行入口仍锁定，0/18；收到明确启动指令后，按预注册执行并独立记录放行结论。


## 接手规则

先读 [README.md](../README.md) 与 [DESIGN.md](DESIGN.md)，再读 [contracts](contracts/README.md) 与相关 ADR。改代码前确认写域与契约，改设计前先改 [DECISIONS.md](DECISIONS.md)。任何对外可见的行为变化都要留下测试或证据，没有证据的完成不算完成。
