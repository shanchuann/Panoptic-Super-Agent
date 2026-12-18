# PCS 当前能力盘查（2026-12-18）

> 依据分支 `codex/design-super-agent-v2`（基于 `origin/main` `29a93146`）。能力盘查的代码基线是本机最新工作树 `c657b4f0`；它比 `origin/main` 多六个本地提交，未随本设计分支推送。方法：读 [DESIGN.md](../../DESIGN.md) v2.0、[STATUS.md](../../STATUS.md)、[HANDOFF.md](../../HANDOFF.md)、任务卡、evidence 与 packages 的源码和 README；未运行产品，未发真实模型请求，未重跑测试。
> 代码基线六个本地提交（f570c649、bdb3ef9c、e8177852、937a521c、8f4ecae4、c657b4f0）中，f570c649 属于 PR #143；其余五个尚未见远端分支。`origin/main` 为 `29a93146`（#137）。

## 一、结论

- PCS 已经是一个能用的本地项目工作台：工作区与项目域、主对话、任务、Run、产物、审计、图谱、看板、收件箱、时间线、执行账本、运行守卫、协作工作台、规则路由、本地 peer 和 BeUI 界面都已落地。
- 它还不是 v2.0 设计的完整 Super Agent：没有通用的 Router 七类分诊与 Worker 契约，没有自动代码评审，也没有收件箱“待判断”。
- 已经实现的“路由”是规则级的：主输入框按操作词自动分发给一个空闲团队成员，或按名点名叫一次交接；不是带置信度、决策审计与统一 Worker 契约的完整 Router。
- 协作工作台已经能跑：名册、团队任务、团队群聊、审批、写域互斥、上下限、成员寻址与 M3 查找；缺线程、未读与点名提醒、房间搜索、成员与角色管理、模板、室内文件共享等协作平台基线功能。
- 本地 peer 是另一个协作入口：可注册 Codex、Claude Code、dsh、Gemini、Cursor Agent 等外部 CLI 与 MCP 文本工具。它们不受项目审批预设治理，这是后续要统一边界的重点。
- 记忆、旁路智能体、可观测性与 M5 实测仍未完成。M5 正式试验 0/18，阶段 2 未放行。

## 二、已实现的能力

| 领域 | 能力 | 状态 | 证据 |
|---|---|---|---|
| 工作区与项目域 | 项目、任务、Run、产物版本与审计的持久化；任务状态机 | 已实现（P1 范围） | [P-001](../P-001/README.md) |
| 项目主对话 | `/plan`、澄清问答、计划审阅 | 部分：确认版本绑定、提前写入拦截与计划过期等尚未验收 | [P-002](../P-002/README.md) |
| 执行账本与恢复 | 副作用记录、幂等键、检查点、取消与重启恢复 | 已实现 | [P-003](../P-003/README.md) |
| 运行守卫 | 每 Run 的步数与 30 分钟时长、每任务 3 次尝试、`limit_stopped` | 已实现 | [P-005](../P-005/README.md) |
| 图、看板、收件箱、时间线 | 图谱为默认视图；看板；五类收件箱；时间线；统一视图状态 | 已实现 | [U-001](../U-001/README.md)、[U-003](../U-003/README.md)、[U-001b](../U-001b/README.md) |
| 界面命名 | 界面把“项目”统一显示为“工作区”（DEC-39） | 已实现 | [U-004](../U-004/README.md) |
| 协作工作台 | 成员名册、团队任务、群聊、事件流、审批、写域互斥、上限、成员寻址与会话标签 | 已实现（M1 至 M4）；PCS Web 默认加载，`PCS_COLLABORATION=0` 可关 | [workbench.md](../../design/workbench.md)、[final-acceptance](../C-002c/final-acceptance.md)、[workbench-chat](../C-002c/workbench-chat.md)、[m2-owner-commands](../C-002c/m2-owner-commands.md)、[m3](../C-002c/m3.md)、[m4-write-scope](../C-002c/m4-write-scope.md) |
| 规则路由 | 主输入框按操作词自动分发，或按名点名；一次交接；Lead 可追问；Lead 与成员可通信 | 已实现（规则级）。项目级模式覆盖、迟滞、升级信号与决策展示待验收 | [pcs-router.md](../C-001/pcs-router.md) |
| 本地 peer | 发现 PATH 上的 Codex、Claude Code、dsh、Gemini、Cursor Agent；注册本地适配器；一次性任务或续聊；@ 点名；转发回复给另一 agent 评审；本地 MCP 文本工具 | 已实现（2026-12-18，c657b4f0）。外部 CLI 不受项目审批预设治理 | `packages/workspace/workspace/README.md`、`packages/client/ui-workspace/README.md` |
| 模型与权限 | BYOK 模型配置、模型与推理档选择、工作区写权限预设、审批与凭证本地存储 | 已实现 | [隔离 Host 预检](../C-002a/m5-preflight-2026-12-10.md) |
| 界面 | BeUI 的输入框、上下文、活动、本地听写、设置导航与用量、统一工作区导航、图谱对话与团队聊天 | 已实现（近期提交） | `git log` 2026-12-15 至 2026-12-18 |

## 三、与 v2.0 设计的差距

| v2.0 设计 | 当前状态 |
|---|---|
| [A-001](../../tasks/A-001.md) 常规模式 Router 与 Worker | 未实现。只已有 DEC-40 的规则路由与自动分发；没有七类分诊、Worker 上下文包与上限契约、通用路由审计，也没有待判断收件箱 |
| [Q-001](../../tasks/Q-001.md) 自动代码评审 | 未实现。`packages/experimental/auto-review` 是工具调用前的权限自动审核，不是代码评审，且默认不在 PCS 启用。方案为参照 Claude Code 团队公开的 Find、Verify、Rank、Report 方法，在 PCS 内用自有 Worker 集成（DEC-47）；不调用 Claude Code 的命令或服务 |
| [U-005](../../tasks/U-005.md) 收件箱待判断 | 未实现。收件箱现有五类，没有“待判断”第六类 |
| [C-003](../../tasks/C-003.md) 协作平台基线 | 部分。已有群聊、名册、任务板、事件流和审批；缺线程、未读与点名提醒、房间搜索、角色与成员管理、模板与室内文件共享 |
| 记忆子系统 | 未见实现或证据；没有记忆存储包 |
| 旁路智能体 S-001 | 只有设计与 ADR，未见实现 |
| 可观测性 O-001 | 未见实现 |
| 外部触发、端侧接入、存算分离 | 尚未实现，按要求暂缓 [runtime.md](../../design/runtime.md) |
| M5 价值评测 | 0/18，阶段 2 未放行 |`n| P1 完整发布验收 | 未完成 |

## 四、风险与文档漂移

- **本地 peer 的权限**：外部 CLI（Codex、Claude Code 等）与 MCP 文本工具不受项目审批预设治理。它们与原生成员的权限不是同一套规则；在常规化前需要统一边界或在界面上明确区分。
- **文档漂移**：根 README 的设计徽章仍标 v1.2；`C-002c/workbench-chat.md` 仍写“项目默认配置继续关闭工作台”，DEC-40 之后 PCS Web 已默认加载协作并可用 `PCS_COLLABORATION=0` 关闭；STATUS 的近期功能记录停在 12 月 12 日。以本盘查与 DECISIONS 为准。
- **基线漂移**：未合入 main 的 6 个本地提交（BeUI、统一导航、团队聊天、本地 peer 等）使“当前 PCS”随分支不同。本盘查以 `c657b4f0` 为准。
- **名称相近**：现有 experimental 的 Auto review 是权限自动审核（允许调用即 Full access，或询问用户），不要把它当成 Q-001 的自动代码评审。方案改为参考 Claude Code 团队公开的 Code Review 方法，在 PCS 内用自有 Worker 集成（DEC-47）；实现尚未开始。

## 五、建议顺序

1. 先推送并评审设计文档与四张任务卡。
2. A-001 是主干前置；Q-001 与 U-005 可以在其评测入口和收件箱投影上并行。
3. C-003 依赖 M5 证据与工作台稳定；M5 正式试验仍在 0/18，不要默认扩大协作拓扑。
