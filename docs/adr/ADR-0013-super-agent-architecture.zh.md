# ADR-0013 超级智能体常规模式与协作模式

[English](ADR-0013-super-agent-architecture.md) | 中文

- 状态 **Accepted**（2026-12-18）
- 决策人 项目维护者。维护者于 2026-12-18 确认以下建议：常规 PCS 使用 Router 与 Worker 架构；协作是显式模式，必须具备协作平台基线功能；拿不准的进入收件箱；增加自动代码评审；端侧接入与存算分离暂缓。

## 背景

P1 采用单 Agent 与单次交接，协作工作台是实验性的可选入口。维护者把常规 PCS 定位为带 Router 与 Worker 的超级智能体架构，并把多智能体协作作为显式的第二种模式。[runtime.md](../../.ome/design/runtime.md) 已经列出 Super-agent 六特性：Router 与 Worker、事件驱动、订阅与直通、全双工、存算分离与 Watchdog。CNB、GitHub 工作流、飞书等端侧接入，外部触发器与存算分离不在近中期范围。路由或评审拿不准时，需要人来判断，而不是猜。

## 决策

- **D1 常规模式。** PCS 是 Router：接收、分诊、路由、派发、监管、汇总、验证与升级。Worker 是受控执行体，带角色、工具白名单、上下文包、写域、上限与 Run。规则优先，模型只用于规则不能判定的边界带；默认单次交接。全双工与进程内 Watchdog 保留。见 [super-agent.md](../../.ome/design/super-agent.md)。
- **D2 协作模式。** 显式模式，包含协作室、名册、群聊、点名与私聊、线程、角色、在线状态、任务板、文件、通知、搜索、权限与审计。PCS 仍是唯一入口的 Router；协作室里的 Lead 是 Router 的主持席位。默认拓扑是 PCS Router 加团队室；成员可以点对点发消息；黑板、流水线与层级按 D9 证据门槛开启。见 [workbench.md](../../.ome/design/workbench.md) 第 16 节。
- **D3 暂缓。** CNB、GitHub 工作流、飞书等端侧接入、外部触发器与存算分离暂缓。保留接口，不排期。W-001 只保留内部事件运行时。
- **D4 自动代码评审。** 带文件写入的任务在验证前，由 PCS Router 触发多智能体评审，参照 Claude Code 团队公开的 Code Review 方案，用 PCS 自己的 Worker 与项目记录执行：多个只读 Reviewer 并行发现，独立 Verify 过滤误报，剩余发现去重并按严重度排序，报告进入任务详情与事件流。Quick、Standard、Deep 级别随改动规模选择；评审规则与项目指令进入发现与验证。作者修复引入的 blocker 与 major，变化部分重审，最多 R 轮。不确定的进入收件箱“待判断”。PCS 不调用 Claude Code 的 CLI 或服务。不自动提交，不自动批准。见 [code-review.md](../../.ome/design/code-review.md)。
- **D5 不确定时先自行解决。** 路由或评审不确定、证据冲突或权限不清时，系统先自行查证：重读请求、判据、项目决定与证据，读代码，运行只读检查或测试，必要时派一个小预算的只读验证或换一名验证者复核。有足够证据就作出决定，记录依据、置信度与是否可逆，不生成收件箱事项。只有仍不能解决，或需要所有者的偏好、取舍或授权时，才创建收件箱第六类“待判断”事项，包含已尝试步骤、问题、选项、证据与建议。相关任务等待所有者答复；答复写入项目决定并恢复任务。

## 影响

- 常规模式是默认的、与 P1 兼容的 M0 与 M1 路径。协作模式仍是显式模式，M5 评测不变。
- 收件箱有六类；第六类是“待判断”。
- Super-agent 六特性中，Router 与 Worker、全双工、进程内 Watchdog 采纳；事件驱动与订阅直通保留内部部分；外部触发器与存算分离暂缓。
- 新增设计文档 [super-agent.md](../../.ome/design/super-agent.md) 与 [code-review.md](../../.ome/design/code-review.md)。决策记录在 [DECISIONS.md](../../.ome/DECISIONS.md) 的 DEC-41 至 DEC-47（DEC-46 已撤销）。
