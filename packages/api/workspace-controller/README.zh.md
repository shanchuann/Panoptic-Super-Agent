---
description: "Host 与 Client 工作区控制：修改工作区导航并跟随其完整投影。"
kind: "package-reference"
---
# Workspace Controller

只有本地项目所有者可注册、断开本机适配器，向其发送文本、授权两个空闲 CLI 智能体协作或转交已有回复供评审。浏览器只提交地址或消息编号，不能选择可执行文件。

[English](README.md) | 中文

项目图按时间倒序返回评审轮次。任务卡显示最新结论及其是否过期。评审子 Run 的数量和用量归入报告，作者尝试单独计数。

仅当当前计划仍因拒绝而无法执行时，所有者的图谱才返回 `planDeclined`。从提示打开对话不会恢复提案或变更决定。

## 概述

`@deepseek-ai/dsh-api-workspace-controller` 拥有 Host 的 `ctx.workspaceController` 服务和生成的 Client `ctx.remote.workspace` namespace。它的 Remote 方法负责创建、重命名、移除和重排 Workspace，在 Workspace 内重排 Session，归档与取消归档 Session，以及跟随完整的 Workspace 投影。当 Client 必须修改或跟随 Workspace 导航时，请通过 API 网关使用它。本包同时拥有 `ctx.directoryPickerController` 与生成的 `ctx.remote.directoryPicker` namespace，因为它承载的选目录 seam 是抽象的，自身从不作为 Loader entry。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

工作区订阅因错误终止后，调用 `ctx.workspaces.retryList()` 可重新读取一次完整列表。在正常订阅、恢复或释放时调用不会重复读取。收到访问拒绝后，列表立即隐藏工作区及归档、置顶会话。此前的命令响应即使迟到也不能恢复旧行。只有新列表读取成功后才重新显示允许访问的项目。

`WorkspaceController.delete` 通过 `WorkspaceDeleteError.rpcError` 报告移除失败。`workspace/session-active` 列出所有者重试前需要停止的活动。删除请求不授予停止其他会话的权限。

`projectGraph` 在有记录时返回任务路由依据、所有者决定和 Run 步数。Worker 回执保留独立会话身份，不用于跳转主会话事件。

Host 控制器会串行执行正确性取决于当前注册表状态的变更，并为预期失败抛出带有稳定错误码的 `RemoteError`。它的 `follow()` 流会同步订阅持久 Workspace 变更，先发出一份完整 baseline，再按顺序发出 `upsert`、`remove`、`order`、`archived` 和 `pinned` 增量。归档与置顶集合都是会话 id 数组，置顶数组把最近置顶的 id 放在前面。重连会以替换 baseline 开始新一代，因此消费方不依赖收到断线期间的每个增量。不带 `stopActivity` 的 `archiveSession` 会以 `workspace/session-active` 拒绝仍有工作在跑的会话，其 details 按族（`turn`、`subagent`、`job`、`schedule`）列出这些工作及各项的 id 与名称；带 `stopActivity: true` 时注册表的提供方先停止这些工作，归档集合持久化后即返回响应，停止在后台收敛。

控制器注入 `remoteAccess`，并经 `typert.resources` 以默认字段 `workspaceId` 登记 `workspace` 资源种类。`workspace/follow` 不读取资源，其调用访问 `global` 资源：principal 不是 owner 的 Peer 只有在其 principal kind 于 [`dsh-api-remote-access`](../remote-access/README.zh.md) 中的 policy 绑定了列出该 action 的 `global` role 时才能订阅它。对这类调用方，baseline、`upsert` 帧与 `order` 中的 id 只保留 `ctx.remoteAccess.allows()` 作为 `workspace` 资源允许的 Workspace，以及它作为 `session` 资源允许的会话 id（各 Workspace 内的会话以及归档与置顶集合），因此 `workspace` role 与 `session` role 也列出同一 action。流记录已下发的 Workspace。某个 Workspace 在下一次变化或新顺序中已不被允许时，流发送一个携带完整过滤后状态的 `replace` 增量帧而不是 `remove`，因为 Client 不会复活已移除的 id；`replace` 是普通增量帧，Client 像开场 baseline 一样整体替换状态，但它不开启新的一代，因此既不报告错误也不重连；访问恢复后，该 Workspace 经普通 `upsert` 重新出现。`remove` 帧表示删除，只发给收到过该 Workspace 的调用方。owner 的帧不过滤。

Client 入口提供 `ClientWorkspaceModel` 和 `createWorkspaceStateStream()`。该模型拥有 Workspace 行、registry 顺序、归档与置顶会话身份、一元变更回显，以及流与一元调用的竞态处理。较新的 Host 行按 `updatedAt` 获胜；已提交的流顺序优先于较旧的一元响应；已经移除的 Workspace id 不会被延迟数据复活。置顶快照仅在会话身份或顺序变化时更新。该包公开与框架无关的快照和订阅，把导航策略与 React 钩子留给 UI owner。`WorkspaceController.archiveSession(sessionId, { stopActivity })` 抛出携带 Host `rpcError` 的 `WorkspaceArchiveError`，界面因此能区分"仍有工作在跑"的拒绝与会话缺失或载体故障，并提议停止这些工作。

<a id="first-use-workspace"></a>
### 首次使用工作区

`workspace.initializeDefault()` 返回持久化的默认工作区；Client service 通过 `workspaces.initializeDefault(signal?)` 提供该操作。它不接受请求参数：固定目录名 `default-workspace` 由 Host 拥有，注册表也以同一路径片段作为初始标题，因此任何语言下同一安装环境都只有一个磁盘路径和一个存储标题。Host 将目录放在其账户的 `<Documents>/deepseek-harness` 下，远程 Web Host 也遵循此规则。操作系统的文件名限制同样适用。Linux 系统查询要求存在 `xdg-user-dir` 且启用了 Documents 目录；不具备该条件的 Host 必须配置 `documentsDirectory` 或使用文件夹选择器。

[Workspace 注册表](../../workspace/workspace/README.zh.md#first-use-workspace)负责资格判断、目录创建和持久化初始化。已有默认工作区直接返回，不再查询 Documents，也不会被重命名或迁移。不满足首次使用条件时返回 `undefined`，启动流程可将目录选择留给用户。查询和创建失败遵循标准 Remote 错误处理。初始化不创建 Session，也不发送消息。

`./default-workspace` 为浏览器消费方导出 `DEFAULT_WORKSPACE_DIRECTORY` 与 `workspaceDisplayTitle(title, localizedDefault)`：仍保留自动标题的工作区按读者语言显示默认名称，其他标题一律原样显示。被用户重命名为 `default-workspace` 的工作区，或从选择器采用的同名文件夹，也会按默认工作区显示；除显示之外没有其他行为依赖该判断。

| 配置 | 默认值 | 用途 |
| --- | --- | --- |
| `documentsDirectory` | 系统 Documents 目录 | 完全限定的 Host 目录覆盖值 |
| `documentsLookupTimeoutMs` | `10000` | 操作系统目录查询的正数最大时长，单位为毫秒 |

Documents 查询占用注册表变更队列，因此其他 Workspace 变更（包括登记已选目录）最多可能等待 `documentsLookupTimeoutMs`。取消可以停止查询；解析成功后，取消不会回滚创建或登记。

-----

`projectGraph` 仅允许所有者读取项目状态。项目有持久任务时，响应包含任务状态和 Run 引用、执行状态及相对路径的产物版本。没有持久任务时，响应字段保持不变。导入的会话证据保留在项目记录中，不会被当作新对话中的跳转目标。

可交付文本报告的 `deliveryReadSeq` 指向任务引用的检查结果。`deliveryPending` 标出尚需核对回执的最近一次所有者决定。两项都来自当前项目，不授予写入或外发权限。

导入历史或移除历史的回执待核对时，所有者可从收件箱打开项目数据面板。图谱提供核对所需的状态。历史正文由项目传输服务单独读取。

`teamCommand` 允许项目所有者创建成员、分派子任务或发送消息。它解析项目主会话，再交给协作工作台服务执行。已登记项目上的拒绝会写入项目审计。显式填写的子任务验收条件会保存到项目任务，并随分派通知发送。省略时项目任务继承父任务的验收条件。分派未完成时可能保留待办任务，分派通知未确认送达时保留已分派的任务。

仅启用协作时，本机所有者才能收到 `projectGraph.room`。`teamCommand` 对邀请、移除、回复、已读位置和点名处理执行相同的身份核验。Host 接受回复前核对当前 Lead、消息序号和送达状态。

有恢复信息时，`recovery` 包含仍处于失败或等待输入状态的任务的最新可恢复 Run、检查点位置、最多三条待核对操作引用、最近一条已批准的核对结论及下一步。`pending` 列出所有尚未结算的操作，按已有记录附上 Unix 毫秒时间戳、操作目标和原因。由项目智能体登记的文件产物也返回实际字节数。Run 的可选产物 ID 指向它再次登记的既有版本。看板与图谱共用响应。持久任务提供验收判据、依赖、缺项、角色、更新时间、证据数量和可在当前会话打开的证据引用。Run 可包含执行者、起止时间及停止原因。产物可标注首次登记该版本的任务。

<a id="model-experience"></a>
## 模型体验

无，因为 Workspace 组织属于浏览器和 Host 的控制状态，并且不注册提示词、工具或会话事件。

#### KV Cache 影响

无直接影响；Workspace 变更不会改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `follow()` 在重连后替换完整投影，不提供持久 cursor 或增量追赶协议。
- 进程内删除标记只会在 Client 模型生命周期内阻止延迟数据复活已移除的 Workspace。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
