# DECISIONS ， 决策唯一登记（Panoptic Super）

> 目的：所有"已确认决策"的唯一权威来源。BRIEF §7、ARCH-DECISIONS §8、HANDOFF §3、STATUS 只引用本表，不再各自复制条目。
> 版本：v1.0 ， 2026-11-07 ， 维护者：Lead ， 状态：持续更新（新增决策必须登记）
> 编号规则：**DEC-xx** 为决策；**ADR-xxxx** 为架构决策记录；**D1–D17** 为 DESIGN 中的设计决策（与 ADR 对应）；**M01–M13** 为 SCOPE 模块；**M0–M6** 为协作模式；**M-001…** 为任务卡。

## 1. 编号约定（避免双义）

| 前缀 | 含义 | 示例 |
|---|---|---|
| DEC-xx | 已确认决策（本表） | DEC-05 |
| ADR-xxxx | 架构决策记录 | ADR-0006 |
| D1–D17 | DESIGN 设计决策 | D16 |
| M01–M13 | SCOPE 纳入模块 | M13 |
| M0–M6 | 协作模式 | M2 |
| MM1–MM4 | 记忆子系统里程碑（原 M1–M4，已改名避免与 M1 拓扑混淆） | MM1 |
| M-001 / P-001 / U-001 / G-001 / C-001 | 任务卡编号 | M-001 |

## 2. 决策清单

| ID | 决策 | 状态 | 日期 | ADR/文档 | 影响文档 |
|---|---|---|---|---|---|
| DEC-01 | 指标口径与资源上限现在锁；目标值分档、基线后锁 | 已确认 | 2026-11-07 | BRIEF §4 | BRIEF/SPEC/metrics |
| DEC-02 | 评测集：基线 20 条，P1 出口扩到 30 条 | 已确认 | 2026-11-07 | BRIEF §4、metrics §0 | BRIEF/SCOPE/SPEC/metrics |
| DEC-03 | 定位：按 B（研究 + 代码/文档交付）推进，A 后置 | 已确认（标假设） | 2026-11-07 | BRIEF §3/§6 | BRIEF/SCOPE/SPEC |
| DEC-04 | 形态：开源（MIT）个人工具；无多租户、无计费、无云端账号 | 已确认 | 2026-11-07 | SCOPE §0/§2 | BRIEF/SCOPE/README |
| DEC-05 | 二次开发：基于源码升级（fork 后在本仓库演进，不跟进上游） | 已确认 | 2026-11-07 | ADR-0002 | SCOPE/ARCH/README |
| DEC-06 | LICENSE：MIT（DeepSeek + 山川不念旧双版权） | 已确认 | 2026-11-07 | SCOPE §0 | README/NOTICE |
| DEC-07 | 会话格式不动；项目独立成 storage 域，不写 SessionHeader | 已确认 | 2026-11-07 | ADR-0003 | SPEC/SCOPE/DESIGN |
| DEC-08 | 记忆：五层金字塔 + 标签策略 + 权重/衰减/pin + 睡眠整合 | 已确认 | 2026-11-07 | ADR-0005 | memory/SCOPE M06 |
| DEC-09 | 记忆参数：保守默认 + 影子模式 + P1 前一次小规模标定 | 已确认 | 2026-11-07 | ADR-0005 D4/D7 | memory |
| DEC-10 | 交互：图优先（图谱默认、看板页签、收件箱、产物双视图） | 已确认 | 2026-11-07 | interaction.md | DESIGN/projects/U-001 |
| DEC-11 | 计划确认：默认风险自适应，首次确认一次 | 已确认 | 2026-11-07 | BRIEF §7、projects §3.4 | projects |
| DEC-12 | 模型：BYOK（自填地址与密钥）+ 按角色分层 + 失败升级 | 已确认 | 2026-11-07 | ADR-0004 | SPEC/DESIGN |
| DEC-13 | 沙箱：首版本地隔离（OS 级限制），云沙箱后置 | 已确认 | 2026-11-07 | ADR-0001 D4 调整 | SCOPE/tools |
| DEC-14 | 不记预算、不计量费用；开发完成后以订阅接入 | 已确认 | 2026-11-07 | BRIEF §4、ADR-0004 D4 | 全仓 |
| DEC-15 | 协作演进：三层上下文 + 黑板 + 协调策略层；最小充分范式、按证据升级 | 已确认 | 2026-11-07 | ADR-0006 D1–D5 | evolution/projects/SCOPE M13 |
| DEC-16 | 上下文包（Context Broker）：共享决策、不共享轨迹 | 已确认 | 2026-11-07 | ADR-0006 D6 | context |
| DEC-17 | M2+ 拓扑需自家 pass^k A/B 证据（D9 门槛） | 已确认 | 2026-11-07 | ADR-0006 D9 | ADR/projects/metrics |
| DEC-18 | Run 身份与能力声明（角色/工具白名单/来源/审批人） | 已确认 | 2026-11-07 | ADR-0006 D10 | projects/治理 |
| DEC-19 | 黑板视图是只读投影；操作走命令 + 审计 | 已确认 | 2026-11-07 | ADR-0006 D8、interaction §3.6 | U-003 |
| DEC-20 | 文档审计修复：以 09-project-audit 为清单，P0 全部、P1 关键项已修 | 已确认 | 2026-11-07 | research/09 | 全仓 |
| DEC-21 | 可演进性契约：内核冻结、四层契约、状态可迁移、升级带证据；新功能只加 provider/边缘服务 | 已确认 | 2026-11-07 | ADR-0007、design/extensibility.md | DESIGN/SCOPE M14/PLAN |
| DEC-22 | 四阶段生命周期：问询 至 任务 至 交付 至 迭代；迭代继承已有资产快速重启 | 已确认 | 2026-11-07 | ADR-0008、design/lifecycle.md | SCOPE M15/projects/UI |
| DEC-23 | 任务范式路由：任务类型决定 playbook，规模与证据决定拓扑；六类预置 + 技能包可插拔 | 已确认 | 2026-11-07 | ADR-0008、design/task-paradigms.md | SCOPE M16/PLAN Z-001 |
| DEC-24 | 事件驱动运行时：触发器 + Router/Worker + 订阅直通 + 全双工 + Watchdog；存算分离预留 | 已确认 | 2026-11-07 | ADR-0009、design/runtime.md | SCOPE M17/PLAN W-001 |
| DEC-25 | P1 完整度定义：一条窄旅程无断点、七界面六态齐全、数据可导出可删除、交付物 8 项；范围收窄、闭环做深 | 已确认 | 2026-11-07 | design/p1-release.md | SCOPE M18/PLAN REL-001/验收 |
| DEC-26 | 三循环分离（交互、执行、学习）；执行账本与幂等语义；检查点与恢复；第一阶段发布门槛加入崩溃恢复演示 | 已确认 | 2026-11-08 | ADR-0010、contracts/agent-runtime.md | SCOPE M19/PLAN P-003 |
| DEC-27 | 能力授权替代简单读写分级；项目工作区内已授权写可连续执行，越界与不可逆操作审批；权限在可信代码判定 | 已确认 | 2026-11-08 | ADR-0010、contracts/capability-approval.md | tools.md/SCOPE M08 |
| DEC-28 | 第一阶段本地优先存储，PostgreSQL/pgvector 延后；OpenTelemetry 纳入第一阶段 | 已确认 | 2026-11-08 | ADR-0010 D6/D7 | SCOPE M20/PLAN O-001 |
| DEC-29 | 旁路智能体：共享主会话快照的只读侧通道，旁路记录与主线分离，显式带入主线 | 已确认 | 2026-11-08 | ADR-0011、contracts/side-agent.md | SCOPE M21/PLAN S-001 |
| DEC-30 | 每个项目有一个长期主对话。系统按风险在直接答复、授权范围内的小改动和多步骤计划之间分流 | 已确认 | 2026-11-22 | [项目主对话](contracts/project-conversation.md) | DESIGN、PLAN、交互设计 |
| DEC-31 | 项目任务与 Run 沿用 project v1 单文件存储；工作区删除完成项包含项目清理和不含内容的审计；导入分配新主会话并保留来源引用 | 已确认 | 2026-12-03 | [项目状态契约](contracts/project-state.md) | P-001、P-003 |
| DEC-32 | 主会话用持久回合结果收口 Run。验证成功为 succeeded，普通未完为 paused，用户停止为 cancelled，模型错误或最后一次副作用失败为 failed。Host 关闭留下运行供重开对账，重开后未结束的尝试记为 interrupted。暂停恢复原 Run，失败或阻塞在约束满足后先 retry。待核对副作用阻塞后续写入，只有已保存回执、已知文件状态或获批人审能解除。每个 Run 保留最新引用式检查点 | 已确认 | 2026-12-03 | [Agent Runtime](contracts/agent-runtime.md) | [P-003](tasks/P-003.md) |

| DEC-33 | U-003 从左栏进入，图谱仍是项目默认视图。图谱、看板、任务详情和项目产物库共用 projectGraph。失败与取消单独归入已结束列，便于区分成功交付。看板只读，状态命令留给 U-003b | 已确认 | 2026-12-03 | [交互设计](design/interaction.md) | [U-003](tasks/U-003.md) |
| DEC-34 | beUI 项目搜索在命令面板的对话框内显示结果列表。面板负责背景与阴影，结果列表沿用同一材质。样式检查的精确例外仅覆盖该组件的 listbox | 已确认 | 2026-12-03 | [Web 样式](../docs/web-styling.md) | [B-006](tasks/B-006.md) |
| DEC-35 | 项目收件箱从左栏进入，聚合待核对、阻塞、等待输入、待验收和中断或失败。看板和收件箱共用同一投影计数，任务详情共用。每个项目当前只显示一个视图，图谱为默认视图 | 已确认 | 2026-12-03 | [交互设计](design/interaction.md#33-收件箱) | [U-001](tasks/U-001.md)、[U-003](tasks/U-003.md) |
| DEC-36 | 收件箱按当前投影中的任务状态计数，恢复摘要只选当前计划及独立任务仍需恢复的尝试。重试使任务就绪后或计划被取代后，旧尝试继续留在记录中。待核对账本和已获批结论各自保留 | 已确认 | 2026-12-04 | [评审验收](evidence/U-001b/review.md) | U-001b、P-003 |
| DEC-37 | 项目图谱已在主对话面板时，目录选择回调只更新项目视图。只有离开其他面板时才执行面板切换。工作区快照已触发的主会话打开可完成，同一项目继续使用现有会话标识 | 已确认 | 2026-12-04 | [冷启动复现](evidence/P-004/before.md) | [P-004](tasks/P-004.md) |
| DEC-38 | Workspace 插件默认允许每个 Run 64 个获准模型步骤、30 分钟墙钟和同一任务 3 次总尝试。任务可覆盖每项默认值。首次启动计为一次尝试，暂停后恢复同一 Run 沿用计数。步骤或时长超限时，先原子写入 `limit_stopped`、任务失败及审计，再以 `project-limit` 取消。回合结束保留已写入的终态 | 已确认 | 2026-12-04 | [运行守卫](contracts/agent-runtime.md#项目运行守卫) | [P-005](tasks/P-005.md) |
| DEC-39 | Web UI 将实体「项目 / Project」统一显示为「工作区 / Workspace」。用户操作的是工作区，项目状态挂在工作区上。领域模型继续使用 project，保留 `project.*` locale key、project-state 与 project-conversation 契约及 ProjectGraph 等代码标识 | 已确认 | 2026-12-05 | [验收记录](evidence/U-004/README.md) | DESIGN、SPEC、项目契约 |
| DEC-40 | PCS 的 web 主入口加载协作工作台。用户选择自动分发或点名时才进行一次交接。其他配置和 M5 试验条件保持原样 | 已确认 | 2026-12-12 | [ADR-0012](../docs/adr/ADR-0012-collaboration-workbench.zh.md) | [路由验证](evidence/C-001/pcs-router.md) |
| DEC-41 | 常规模式采用 Super Agent 双层架构：PCS 是 Router，Worker 是受控执行体。规则优先，模型只在边界带；默认单次交接；全双工与进程内 Watchdog 保留；事件驱动只保留内部事件 | 已确认 | 2026-12-18 | [super-agent.md](design/super-agent.md)、[DESIGN.md](DESIGN.md) v2.0 | A-001 |
| DEC-42 | 多智能体协作模式是显式模式，必须具备协作平台基线功能；PCS 仍是唯一入口 Router，协作室里的 Lead 是主持席位；默认拓扑为 PCS Router 加团队室，成员可点对点；黑板、流水线、层级按 D9 证据开启 | 已确认 | 2026-12-18 | [workbench.md](design/workbench.md) §16 | C-003 |
| DEC-43 | CNB、GitHub 工作流、飞书等端侧接入与存算分离暂缓；保留接口，不排期；W-001 只保留内部事件运行时 | 已确认 | 2026-12-18 | [runtime.md](design/runtime.md)、[DESIGN.md](DESIGN.md) §3.1 | W-001 |
| DEC-44 | 自动代码评审：带文件写入的任务在验证前，由独立只读 Reviewer 对变更集自动评审；发现结构化，含严重度、文件行号、证据与建议；作者修复后复评，最多 R 轮；结论、证据与用户决定存项目域 | 已确认 | 2026-12-18 | [code-review.md](design/code-review.md) | Q-001 |
| DEC-45 | Router 分诊或评审拿不准、证据冲突或权限不清时，不猜、不自动派发；在系统收件箱生成“待判断”条目，含问题、选项、证据与建议；用户回复后写项目决定并恢复；答复前任务等待输入。收件箱新增第六类 | 已确认（DEC-48 补充：先自行查证） | 2026-12-18 | [super-agent.md](design/super-agent.md) §4、[interaction.md](design/interaction.md) §3.3.1 | U-005 |
| DEC-46 | 自动代码评审支持 Claude Code 的本地 `/code-review`（别名 `/review`）作为可选评审引擎，与 PCS 原生 Reviewer 并列：无头运行在任务变更快照上，仅取报告，不传 `--fix`、`--comment`、`--post`；Claude Code 的 Important、Pre-existing、Nit 保留原词并映射为 PCS 严重度；版本、模型、目标与原始输出随评审记录；托管 GitHub Code Review 随 GitHub 接入暂缓 | 已撤销（2026-12-18，用户澄清：参考 Claude Code 团队公开方案并集成进 PCS，非复用 Claude Code） | 2026-12-18 | [code-review.md](design/code-review.md) | Q-001 |
| DEC-47 | 自动代码评审参照 Claude Code 团队公开的 Code Review 方案并在 PCS 内集成：用自有 Router 与 Worker 执行四阶段 Find、Verify、Rank、Report——多个只读 Reviewer 并行发现，独立验证过滤误报，去重并按严重度排序，本地报告进入任务详情与事件流；评审级别 Quick、Standard、Deep 随变更规模选择；评审规则与项目指令带版本进入上下文；不调用 Claude Code 的命令、服务或计费；拿不准进收件箱 | 已确认 | 2026-12-18 | [code-review.md](design/code-review.md) | Q-001 |
| DEC-48 | 遇到不确定先自行解决：Router 或评审者先重读请求、判据、项目决定与证据，查文档与代码，运行只读检查或测试，必要时派小预算的只读验证或换验证者复核；有足够证据就按证据决定，并把结论、依据、置信度与是否可逆写入项目域，自动决定可回看与撤销。只有需要用户偏好、取舍或授权，权威信息冲突，或有限次查证后仍不能解决时，才生成收件箱“待判断”，条目须列出已尝试的自行解决步骤 | 已确认 | 2026-12-18 | [super-agent.md](design/super-agent.md) §4 | A-001、U-005 |
| DEC-49 | 多智能体协作与 PCS 合并内核、分开界面：只有一个项目域、一个 Router、一份 Worker 契约、一套执行账本与审批、一套审计与收件箱。多智能体协作是显式模式，不拥有独立的任务状态、计划、确认、Run 或账本；Lead 是 Router 在协作室的主持席位，经项目域命令管理任务；团队任务是项目任务的子项与执行视图；只有使用方式与界面分开 | 已确认 | 2026-12-18 | [lean-scope.md](design/lean-scope.md) §2.3 | A-001、C-003 |
| DEC-50 | v2.1 范围收敛：保留 Router 与 Worker、自动代码评审、判断收件箱、协作平台四组基线与最小记忆；协调策略与事件运行时并入 Router，生命周期并入 P-002，任务范式改为 research/code 两套任务预设；自动代码评审先做 Standard 级，协作基线先做线程、未读与点名提醒、房间搜索、角色与成员管理；冻结或暂缓权重衰减与睡眠整合、旁路智能体、OTel、可演进契约、云执行、更多协作拓扑、模板与室内文件共享、Quick/Deep 评审级别；本地 peer 保持实验不扩展；M5 按预注册继续但不阻塞常规模式 | 已确认 | 2026-12-18 | [lean-scope.md](design/lean-scope.md) §4 | A-001、Q-001、U-005、C-003 |
| DEC-51 | 范围准入规则：未完成 A-001 前不开新顶层模块；新能力先进已有模块；新建顶层概念必须同时合并或废止一个旧概念；没有验收判据与证据的“以后可能有用”不进主计划；能用配置或 preset 解决的不做成模块，能用 DSH 已有能力的不重写 | 已确认 | 2026-12-18 | [lean-scope.md](design/lean-scope.md) §5 | PLAN |
| DEC-52 | 冻结或暂缓不等于取消：所有后置项排入[后置路线图](design/roadmap-after-v2.1.md)的阶段 II（v2.2）、III（v2.3）、IV（v3），按进入条件与验收证据回来。阶段 II 包括评审 Quick/Deep、协作模板与室内文件共享、记忆进阶、OpenTelemetry、可演进性契约、本机 peer 的真实 CLI 联调与统一权限；阶段 III 包括旁路智能体与黑板、流水线、层级、辩论拓扑；阶段 IV 包括云执行、存算分离与外部触发/端侧接入。它们不插队 v2.1 主队列 | 已确认 | 2026-12-18 | [roadmap-after-v2.1.md](design/roadmap-after-v2.1.md) | PLAN |

决策人：用户。备注：用户指示收尾本功能（DEC-39）。

## 3. 未决（不计入已确认）

| ID | 问题 | 责任方 | 备注 |
|---|---|---|---|
| OPEN-01 | 项目与 Git 仓库的关系（一项目一目录？多仓库？） | Lead | projects §15 |
| OPEN-02 | 项目模板是否进 v0.1 | Lead | projects §15 |
| OPEN-03 | 项目数据可移植性边界 | Lead | projects §15 |
| OPEN-04 | 供应商内置预设（v0.1 不做） | 用户 | BRIEF §6 |

## 4. 引用规则

- 新增/修改决策：先改本表，再改受影响文档，最后在 STATUS 追加一行变更记录；
- 任何文档引用"已确认决策"时写 ID（如 DEC-15），不复制正文；
- 决策反悔：状态改"已撤销（日期，原因）"，保留历史行，不删除。
