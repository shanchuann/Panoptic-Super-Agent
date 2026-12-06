# 交接说明

## 当前状态

协作工作台 1a 随 PR #118 合入主分支。1b 在 PR #120 交付真实投影、项目守卫、关闭顺序、成员逐次审批与重启对账。浏览器回放验证所有者在只读历史中批准、拒绝和等待超时。Windows 回放检查取消前后的进程树，并在重启后核对已取消 Run。父任务先通过校验再关闭子任务，改派失败会保留原 Run，Host 中断后的团队任务可以释放或重新分派。工作台默认关闭。维护者批准了 [ADR-0012](../docs/adr/ADR-0012-collaboration-workbench.zh.md) 的成员权限修订。PR #122 提供所有者确认、成员预设、按 Run 的文件授权与审计。见 [权限验收](evidence/C-002c/permissions.md)。M2 新增所有者命令和工作台建成员、派工表单。见 [M2 验证记录](evidence/C-002c/m2-owner-commands.md)。后续为 M3 寻址、M4 治理与 M5 价值基线。见 [C-002b 复现与验证](evidence/C-002b/README.md)。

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

P-005 合入后开展 P-002 问询与计划确认。先完成 Brief、排除项、一次确认和计划门禁，再推进验证分级与 U-001c。


## 接手规则

先读 [README.md](../README.md) 与 [DESIGN.md](DESIGN.md)，再读 [contracts](contracts/README.md) 与相关 ADR。改代码前确认写域与契约，改设计前先改 [DECISIONS.md](DECISIONS.md)。任何对外可见的行为变化都要留下测试或证据，没有证据的完成不算完成。
