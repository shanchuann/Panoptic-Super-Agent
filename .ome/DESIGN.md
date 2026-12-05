# Panoptic Super 超级智能体设计文档（v1.2）

> 状态：设计已确认，2026-11-08 更新至 v1.2
> 上级：[BRIEF.md](BRIEF.md)（立项）、[SCOPE.md](SCOPE.md)（范围）、[ADR-0002](../docs/adr/ADR-0002-fork-refactor-and-product-roadmap.md)（二次开发方式）
> 本文件说明这个超级智能体由哪些部分组成、每部分负责什么、彼此如何协作、先做什么。

## 0. 阅读顺序

1. 本文件第 1 至 4 节：产品定义、设计原则、总体架构、模块清单。
2. [design/lifecycle.md](design/lifecycle.md)：四阶段生命周期与门禁。
3. [design/task-paradigms.md](design/task-paradigms.md)：任务范式与技能。
4. [design/runtime.md](design/runtime.md)：事件驱动运行时。
5. [design/interaction.md](design/interaction.md)：图优先的交互。
6. [design/projects.md](design/projects.md)：项目域与数据模型。
7. [design/context.md](design/context.md)：上下文装配与压缩。
8. [design/memory.md](design/memory.md)：分层记忆、作用域与有效性。
9. [design/tools.md](design/tools.md)：工具执行与能力授权。
10. [design/extensibility.md](design/extensibility.md)：可演进契约与升级。
11. [design/p1-release.md](design/p1-release.md)：P1 完整度与发布。
12. [.ome/contracts/](contracts/README.md)：五份可执行契约。
13. [ADR-0010](../docs/adr/ADR-0010-runtime-loops-and-execution-ledger.md)：三循环、执行账本与能力授权。
14. [design/side-agent.md](design/side-agent.md)：旁路智能体。
15. 调研依据：[.ome/research/](research/)。
16. [design/frontend-upgrade.md](design/frontend-upgrade.md)：桌面端前端升级范围、BeUI 组件映射与验收。

## 1. 产品定义

**一句话**：用户创建一个项目，用自然语言说出目标，智能体自行完成澄清、规划、任务安排、分工执行、验证与交付；跨会话记得住人、项目和经验。

**产品形态**：开源（MIT）、个人自用、自带 API 密钥（BYOK）；无多租户、无计费、无云端账号，所有状态与数据在本机。

**每个项目有一个主对话。** 问答、改动、确认和接续都从这个入口发起。任务图展示进度、依赖、阻塞与产物，节点详情承载对应的验证证据和执行记录。见 [交互设计](design/interaction.md)。

与聊天机器人的分界：
- 有项目容器与结构化状态（不是一次性对话）；
- 有交付物（版本化、可预览、可回滚、可溯源）；
- 有验证闭环（判据 + 证据，而不是"我说完成了"）；
- 有长期记忆与上下文用量控制；
- 有安全边界与资源上限。

不做（v0.1，见 SCOPE §2）：通用聊天、多租户 SaaS、自研模型、插件市场、开放桌面 GUI 自主操作、移动端、私有化部署。

## 2. 设计原则（冲突时的裁决顺序）

1. **先证据，后结论**：任何事实性记忆都能下钻到原始证据；没有证据的"事实"不进长期记忆。
2. **上下文是配额，不是仓库**：所有注入都受配额约束；能放句柄就不放原文。
3. **状态外置、事件追加**：会话与项目状态都可重放；压缩只生成视图，不删除事实。
4. **统一执行契约**：内置工具、MCP、代码执行、子智能体同构为 `execute(name, input) 至 result`。
5. **能力即 seam**：记忆、模型、工具、沙箱、项目各由 Service Definition / Provider / Consumer 三角构成，后端可换。
6. **默认只读、越权必审批**：写、付款、外发三类动作强制人工确认；不可信内容不得直接驱动高危工具。
7. **模型可见 等价于 已记录**：任何进入模型请求的内容必须能从会话/记忆事件重建。
8. **外部验证优先于自我反思**：用测试、schema、工具返回校正；模型自评只作参考。
9. **资源与停止条件是机制**：时长/步数/重试上限、停止条件不依赖提示词自律（不计量费用）。
10. **能力可验收**：每个模块有可执行判据与证据；没有判据的功能不算完成。

## 3. 总体架构

```text
┌──────────────────────────────────────────────────────────────┐
│ 交互层   工作区图谱（默认）， 节点详情，收件箱，CLI/SDK        │
├──────────────────────────────────────────────────────────────┤
│ 项目层   Project，Brief，Goal，Task DAG，Artifact，Audit │
│          （黑板=项目域，协作状态唯一权威）                     │
├──────────────────────────────────────────────────────────────┤
│ 协调策略层 模式选择，上下文包路由，决策审计                  │
├──────────────────────────────────────────────────────────────┤
│ 会话层   Session（append-only 事件日志）， 投影，回放          │
├──────────────────────────────────────────────────────────────┤
│ 编排层   Agent Loop，规划，Todo，子智能体，调度，停止条件 │
├──────────────────────────────────────────────────────────────┤
│ 上下文层 组装，配额，压缩(C0–C4)，溢出，记忆注入           │
├──────────────────────────────────────────────────────────────┤
│ 记忆层   L0 证据 至 L1 情节 至 L2 事实 至 L3 概念 至 L4 画像      │
│          标签策略，权重/衰减，睡眠整合，删除级联            │
├──────────────────────────────────────────────────────────────┤
│ 工具层   execute()，权限/审批，MCP，PTC，沙箱             │
├──────────────────────────────────────────────────────────────┤
│ 模型层   网关：路由，降级，多模态，用量记录                 │
├──────────────────────────────────────────────────────────────┤
│ 治理层   资源限制，审计，安全策略，评测                     │
└──────────────────────────────────────────────────────────────┘
```

端到端一次任务的流转：

```text
用户："做 X"
 至 项目层：建项 / 澄清 / Brief / 计划（任务 DAG）
 至 编排层：分配任务 至 主智能体 + 子智能体执行
 至 上下文层：按配额组装（项目状态 + 记忆卡 + 工具结果摘要）
 至 工具层：执行工具（审批/沙箱）至 结果压缩/溢出
 至 记忆层：异步抽取事实、更新权重、睡眠整合
 至 编排层：验证器按判据验证 至 产物入库
 至 项目层：里程碑/交付 至 用户验收 至 迭代
 至 全程：会话事件 + 项目审计 + 用量记录（不计费）
```

v1.2 在状态层加入执行账本，在能力层加入能力网关，在保障层加入可观测性。执行账本保存副作用记录与检查点，能力网关统一授权与审批，可观测性追踪项目到工具的完整链路。

### 3.1 三个运行循环

系统内部有三个生命周期独立的循环，共享项目状态。

| 循环 | 输入 | 输出 | 生命周期 |
|---|---|---|---|
| 交互循环 | 用户自然语言、项目状态 | 直接回答、创建任务、修改任务、澄清请求 | 单轮或短会话 |
| 执行循环 | 任务、上下文包 | 运行、产物、证据 | 跨步骤，可暂停恢复 |
| 学习循环 | 事件、产物、运行结果 | 记忆写入、合并、失效、删除 | 异步批处理 |

日常问答只经过交互循环，不创建任务。只有需要执行或修改项目的请求才进入任务阶段。执行循环负责规划、工具调用、检查点与验证。学习循环负责把结果沉淀为记忆。

## 4. 模块清单

| 模块 | 负责 | 不负责 | 文档 | 基座落点 | 状态 |
|---|---|---|---|---|---|
| 交互（Interaction） | 工作区图谱、节点详情、收件箱、记录下钻 | 业务状态与执行 | [interaction.md](design/interaction.md) | Client 组件 + Host 投影接口 | 待建 |
| 项目（Project） | 容器、状态机、任务 DAG、产物、审计 | 执行、模型调用 | [projects.md](design/projects.md) | 新 `storageDomain` 域 + Host service + Client slot（复用 `workspace/*` 模式） | 待建 |
| 记忆（Memory） | 分层存储、标签、权重/衰减、检索注入、删除 | 会话日志本身 | [memory.md](design/memory.md) | 新 `storageDomain` 域 + Host service + `agent/pre-step` 注入 | 待建（R-001） |
| 上下文（Context） | 组装、配额、压缩、溢出、记忆注入协同 | 记忆持久化 | [context.md](design/context.md) | `system-prompt`/`compaction`/`spill`/`ptc-runtime` | 复用+扩展 |
| 工具（Tools） | 注册、发现、执行、权限、审批、MCP、PTC | 模型推理 | [tools.md](design/tools.md) | `core/tools`/`mcp`/`sandbox`/`guard` | 复用+扩展 |
| 执行账本（Execution Ledger） | 副作用记录、幂等键、检查点、崩溃恢复 | 业务规则 | [contracts/agent-runtime.md](../.ome/contracts/agent-runtime.md)、[ADR-0010](../docs/adr/ADR-0010-runtime-loops-and-execution-ledger.md) | 新 runtime 包 | 待建（P-003） |
| 旁路智能体（Side Agent） | 共享主会话快照的只读侧通道；旁路记录隔离；显式带入主线 | 主会话状态 | [design/side-agent.md](design/side-agent.md)、[ADR-0011](../docs/adr/ADR-0011-side-agent.md) | client 侧栏 + project 存储 | 待建（S-001） |
| 可观测性（Observability） | 项目至工具链路追踪、指标与审计关联 | 业务状态 | [contracts/agent-runtime.md](../.ome/contracts/agent-runtime.md) | OpenTelemetry 适配 | 待建（O-001） |
| 协调策略（Coordination） | 拓扑选择、上下文包路由、模式审计、人工覆盖 | 具体执行、模型推理 | [evolution.md](design/evolution.md)、[ADR-0006](../docs/adr/ADR-0006-collaboration-model.md) | 新 coordination 插件 | 待建（C-001） |
| 扩展契约（Extensibility） | 契约分级、版本兼容、升级演练、provider 替换 | 业务功能 | [extensibility.md](design/extensibility.md)、[ADR-0007](../docs/adr/ADR-0007-evolvability-contract.md) | 跨包契约测试 + scripts | 待建（X-001） |
| 生命周期（Lifecycle） | 问询/任务/交付/迭代、变更控制、继承与加速 | 具体执行 | [lifecycle.md](design/lifecycle.md)、[ADR-0008](../docs/adr/ADR-0008-lifecycle-and-paradigms.md) | project 域 + client + prompts | 待建（Y-001） |
| 任务范式（Paradigms） | 类型注册表、playbook、技能包、路由审计 | 拓扑选择 | [task-paradigms.md](design/task-paradigms.md) | 新 paradigm 包 + skill 包 | 待建（Z-001） |
| 事件运行时（Runtime） | 触发器、分诊、订阅直通、全双工、Watchdog | 具体执行 | [runtime.md](design/runtime.md)、[ADR-0009](../docs/adr/ADR-0009-event-driven-runtime.md) | 新 runtime 包 | 待建（W-001） |
| 编排（Orchestration） | 循环、规划、Todo、子智能体、停止条件 | 项目业务状态 | projects.md §4 | `agent-loop`/`goal`/`plan`/`todo`/`subagent` | 复用+扩展 |
| 模型网关（Gateway） | 路由、降级、多模态、用量记录、BYOK 配置 | Agent 策略 | [ADR-0004](../docs/adr/ADR-0004-model-gateway.md) | `llm/*`/`attachment/*`/`settings/*`/`credentials/*` | 待重构（R-002） |
| 会话（Session） | 事件日志、投影、回放、恢复 | 项目状态 | [ADR-0003](../docs/adr/ADR-0003-session-project-state.md) | `session/*`/`session-query/*` | 复用，目标驱动扩展（R-003） |
| 交付（Deliverables） | 产物版本、预览、回滚、溯源 | 产物内容生成 | projects.md §7 | `deliverables/*` | 复用 |
| 治理（Governance） | 审批、资源限制、审计、评测 | 业务功能 | G-002 承载（无独立 ADR） | `guard`/`interaction`/`credential` | 部分复用，待补 |

## 5. 三处内容层重构（用户点名）

### R-MEM 记忆子系统（详见 memory.md）
- 从"会话日志 + 压缩"扩展为五层记忆金字塔；
- 关键创新：标签决定管理策略、权重公式决定保留周期、睡眠整合维护长期质量；
- 存储独立于会话 JSONL（不动已发布格式），通过事件关联。

### R-LLM 模型网关（ADR-0004 待写，本文只定边界）
- 统一入口：`resolve(request) 至 Spec`（路由、模型、多模态能力、资源上限）；
- 能力差异显式声明：文本/图像/音频/工具调用/缓存/上下文窗口；
- 降级链：主模型超时/限流/步数超限 至 备选模型 至 降档提示；
- 用量：每请求 token/步数落事件，供资源限制与诊断展示（不计费）。

### R-SESS 会话与项目（ADR-0003 待写）
- 会话仍是 append-only 事件日志与执行轨迹；
- 新增项目层作为业务状态容器，项目事件引用会话事件；
- 目标驱动连续工作：Goal + Round Driver + 停止条件（时长/步数/无进展/用户暂停）。

## 6. 能力地图（与第一轮能力的对应）

| 能力 | 本设计中的落点 | 验收（摘要） |
|---|---|---|
| C1 会话与状态 | 会话层 + 项目层 | 崩溃恢复、回放一致 |
| C2 目标与长时序规划 | 编排层 + 项目任务 DAG | 计划可见、可修订、可停止 |
| C3 工具面与执行 | 工具层 | 新工具 ≤1 天接入、权限声明齐全 |
| C4 记忆 | 记忆层 | 关闭不写、删除不可检索、跨会话命中 |
| C5 模型网关与多模态 | 模型层 | 3 模型切换、降级用例 |
| C6 交付与溯源 | 项目产物 + deliverables | 版本化、可回滚、可溯源 |
| C7 治理与安全 | 治理层 | 5 类攻击用例全拦截 |
| C8 自主性与接管 | 编排层 Autopilot | 停止/资源限制/接管用例 |
| C9 可扩展 | 插件/profile/preset | 新能力不改内核 |
| C10 可评测 | 评测 harness | 五项指标报告 |

## 7. 关键设计决策

| 编号 | 决策 | 状态 | 依据 |
|---|---|---|---|
| D1 | 默认单 agent/单 Lead（M0/M1）；拓扑由协调策略层按证据升级，不做自由多智能体（ADR-0006） | 已定 | 约 15× token；失败集中在系统设计 |
| D2 | 会话/项目状态 append-only，压缩只做视图 | 已定 | 可恢复、可审计 |
| D3 | 工具对外 MCP、对内统一 execute() | 已定 | MCP 2026-07-28 无状态核心 |
| D4 | 记忆分层 + 标签 + 权重衰减（本设计核心） | 已定（ADR-0005） | 货拉拉/腾讯/学术界方案综合 |
| D5 | 项目为一等公民，会话是项目内线程 | 已定（ADR-0003） | 用户需求（自然语言建项） |
| D6 | 交付物版本化 + 证据可追溯 | 已定 | 与聊天产品分界 |
| D7 | 资源/停止条件为机制，不靠自律（不计量费用） | 已定 | 可靠性与防跑飞要求 |
| D8 | 记忆存 `storageDomain` 独立域，不改会话格式；注入走 `agent/pre-step` | 已定（ADR-0005） | 06-repo-seams §1–§3、R2 |
| D9 | Project 新建 storage 域 + Host service + Remote + Client slot，不写 SessionHeader | 已定（ADR-0003） | 06-repo-seams §4、R3 |
| D10 | 指标口径与硬熔断现在锁，目标值分档、基线后锁定 | 已定 | 用户 2026-11-07 确认 |
| D11 | 交互图优先：图谱为默认主页，聊天记录为节点属性 | 已定 | interaction.md |
| D12 | 计划确认默认风险自适应，首次确认一次 | 已定 | projects.md §3.4 |
| D13 | 模型按角色分层 + 失败升级，验证者独立 | 已定（ADR-0004） | 用户 2026-11-07 确认 |
| D14 | 首版模型接入 BYOK：用户自填请求地址与密钥，三档映射可配置 | 已定（ADR-0004 D6） | 用户 2026-11-07 确认 |
| D15 | 产物双视图、侧栏保留可折叠、节点默认折叠 D1 | 已定 | 用户 2026-11-07 确认 |
| D16 | 协作演进：三层上下文分离 + 黑板 + 协调策略层；默认最小充分范式、按证据升级（对 D1 的补充，不冲突） | 已定（ADR-0006） | 用户 2026-11-07 确认 |
| D17 | Worker 不继承历史，改用 Context Broker 生成的上下文包 | 已定（ADR-0006） | 用户 2026-11-07 确认 |
| D18 | 可演进性契约：内核冻结、四层契约、状态可迁移、升级带证据（ADR-0007） | 已定 | 用户 2026-11-07 确认 |
| D19 | 四阶段生命周期：问询至任务至交付至迭代；迭代继承已有资产（ADR-0008） | 已定 | 用户 2026-11-07 确认 |
| D20 | 任务范式路由：类型定 playbook、规模定拓扑；事件驱动运行时与 Watchdog（ADR-0008/0009） | 已定 | 用户 2026-11-07 确认 |
| D21 | 三循环分离（交互、执行、学习）；执行账本、检查点与恢复；发布门槛含崩溃恢复演示（ADR-0010） | 已定 | 2026-11-08 评审采纳 |
| D22 | 能力授权模型与 OpenTelemetry 可观测性；本地优先存储，PostgreSQL 延后（ADR-0010） | 已定 | 2026-11-08 评审采纳 |
| D23 | 旁路智能体：独立旁路线程与记录，快照上下文，默认只读，显式带入主线（ADR-0011） | 已定 | 用户 2026-11-08 提出 |

## 8. 演进路线

| 阶段 | 范围 | 退出判据 |
|---|---|---|
| P1 Web（当前） | 品牌替换 + 记忆/模型/会话三处重构 + 项目最小闭环 | 本机 Web 可演示"一句话建项 至 3 任务 至 产物"：记忆跨会话命中；资源限制生效 |
| P2 桌面 | Win/macOS/Linux 客户端，与 Web 共用数据 | 三平台安装包启动，项目可迁移 |
| P3 移动 | App 远程控制桌面（单独立项，安全 ADR） | 配对鉴权、断线重连、操作审计 |

记忆子系统内部里程碑（MM1–MM4）见 [memory.md §14](design/memory.md#14-里程碑)。

## 9. 验收与评测

- 能力验收：各模块文档的判据表（memory §13、projects §13、context §9、tools §10）；
- 项目级评测：基线 20 条 held-out（P1 出口扩到 30 条）+ 五项指标（完成率、pass^k、接管率、P95 时长、用量诊断）；
- 安全评测：≥5 条攻击用例（直接注入、间接注入、工具投毒、越权读取、外发回连）必须全拦截；
- 记忆专项：抽取准确率、召回率、陈旧率、删除彻底性、token 节省。

## 10. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 记忆子系统复杂度高 | 延期、效果不达预期 | 分 M1–M4 交付，先文件式最小闭环 |
| 权重公式参数难校准 | 该记的忘了/该忘的还在 | 参数可配置 + 评测驱动调参 + 用户纠正入口 |
| 项目状态与会话状态双写不一致 | 状态漂移 | 单一写入口 + 事件溯源 + 对账任务 |
| 子智能体资源失控 | 时长/步数超支 | 并发上限 + 每任务资源上限 + 硬熔断 |
| 品牌替换遗漏 | 合规风险 | R-005 清点清单 + 截图对比 |
| 上游不跟进 | 安全补丁滞后 | 高危漏洞人工评估 cherry-pick |

## 11. 与现有文档的关系

- SCOPE v0.3 的 M01–M13 与本文模块、子文档、任务卡一一对应（M01/M02至会话层，M03至编排，M04/M05至工具层，M06至记忆，M07至交互，M08至治理，M09至评测，M10至资源限制，M11至项目层，M12至模型网关，M13至协调策略层/evolution）；
- 本文细化 [.ome/SPEC.md](SPEC.md) 的 FR-01…FR-24：FR 编号保留，§10 的基座映射以本文与 [.ome/research/06-repo-seams.md](research/06-repo-seams.md) 为准；
- 本文新增 SPEC 未覆盖的三块：项目制编排、记忆权重/衰竭机制、上下文配额；
- 落地任务的写域与判据更新到 [.ome/PLAN.md](PLAN.md)（R-001…R-004 细化，新增 P-001 项目插件、M-001 记忆插件等）；
- 基座落点与不可改动项以 [.ome/research/06-repo-seams.md](research/06-repo-seams.md) 为准：记忆=`storageDomain` 独立域 + `agent/pre-step` 注入；项目=新 storage 域 + Host service，不碰 `SessionHeader` 与会话 JSONL；
- 已落 ADR：ADR-0003（会话/项目状态）、ADR-0004（模型网关）、ADR-0005（记忆权重与遗忘）、ADR-0006（协作模型），均为 Accepted。

## 12. 参考

- 记忆：[.ome/research/04-memory-landscape.md](research/04-memory-landscape.md)
- 市场与工程：[.ome/research/05-superagent-landscape.md](research/05-superagent-landscape.md)
- 基座扩展点：[.ome/research/06-repo-seams.md](research/06-repo-seams.md)
