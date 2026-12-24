# 交接说明

## 当前状态

A-001 与 U-005 的恢复和查证已随 #156 和 #158 合入。[真实模型复验](evidence/A-001/provider.md)区分规则、模型独立分类与产品建议。修订后规则在原样本和新增样本各命中 20/20，独立模型严格匹配 17/20。权限不清和意图不明的产品用例都进入[待判断](evidence/U-005/live-advice.json)，零派发。Windows 实际沙箱只支持部分强制，[固定测试](evidence/U-005/inspection.md)在启动命令前拒绝。

[自动代码评审 Standard](evidence/Q-001/README.md) 随 #157 进入项目验证路径。每项写入任务按已有账本、版本和内容摘要冻结补丁，并行查找，逐项独立核查。需要判断时在原收件箱答复，复核通过前无法完成任务。真实模型使用本机 PCS Web 的 OpenCode Go 引用。默认 headless 未挂载凭据服务，不能据此判断 Web 不可用。合并采用[本地验收](CI-POLICY.md)，保留[恢复](evidence/A-001/recovery.md)和[只读沙箱](evidence/U-005/inspection.md)的执行约束。外部 CLI 写入保持关闭。M5 按预注册排在本机阶段 III，历史记录 0/18 保持原样。

[C-003](evidence/C-003/README.md) 整合工作区导航、BeUI、线程、未读、点名、搜索和成员管理。显式进入协作室时，侧栏自动收起，按需读取当前项目本机登记并播放模糊渐显。退出后侧栏展开。#146 后续只读 peer 代码须在阶段 II 保持按房间加载。外部 CLI 的写入与命令仍关闭。

[M-001 项目记忆](evidence/M-001/README.md)随 #160 合入，复用现有审批卡。项目主会话保存前核对原文，关联会话只读。重启后五条记忆全部找回并核对来源。OpenCode Go 在隔离项目中完成一次保存和另一个会话的搜索，四次请求共 43,724 tokens。自动注入仍关闭，ADR-0005 D7 的一周影子观察尚未完成。

[PCS 命令](evidence/PCS-CLI/README.md)统一为源码 `pnpm pcs` 和安装后 `pcs`。首次运行 `pnpm pcs acp --help` 与 `pnpm pcs web --help` 不需要创建个人配置。保留插件清单、包名、内部运行时数据目录和已发布会话标识。外部只读 peer 的程序名与本机 PCS 命令分开管理。

下一项为设计分支 `codex/design-super-agent-v2` 的 G-001。复用已有模型、凭据、权限、用量与资源上限服务。为 G-002 补齐可执行验收，再按发布定义核对 REL-001。旧会话格式、项目决定与执行账本各自保持原有职责。

## 首版合入记录

2026-12-23，继 #140 和 #153 后，[#154](https://github.com/shanchuann/Panoptic-Super-Agent/pull/154) 已合入；合入提交及交接文档提交前的 main HEAD 为 `cc711a7b90973e5e098c7f8f14bf50c42707e782`。#154 已处理五条初审和两条复审意见，验证与失败复跑见 [A-001](evidence/A-001/README.md) 和 [U-005](evidence/U-005/README.md)。主检出 D:/Code/SuperAgent 已快进；从最新 main 另开工作分支。pcs-p002 和 pcs-skills 已从 Git 注销，12 月 24 日复查两个目录均已不存在。已清理本轮临时日志与说明，按测试路径复核无匹配进程和监听端口。设计工作树 SuperAgent-design-v2（69999041）与 #146 草稿分支（112d844c）保留。未改动旧检出：workbench-m2、workbench-permissions、pcs-npm-pr98、SuperAgent-workbench-design、SuperAgent-workbench-mvp 有本地改动，其中 pcs-npm-pr98 有一个本地提交。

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

## 后续约束

P-002 复用正式计划审阅。拒绝、取消、过期或重启中断后须重新提出修订，退出计划模式只解除模式限制。见 [P-002 记录](evidence/P-002/README.md)。M5 继续使用[预注册顺序和命令](evidence/C-002a/M5-preregistration.md)，阶段 III 才执行，保留[原预检](evidence/C-002a/m5-preflight-2026-12-10.md)。

## 接手规则

先读 [README.md](../README.md) 与 [DESIGN.md](DESIGN.md)，再读 [contracts](contracts/README.md) 与相关 ADR。改代码前确认写域与契约，改设计前先改 [DECISIONS.md](DECISIONS.md)。任何对外可见的行为变化都要留下测试或证据，没有证据的完成不算完成。
