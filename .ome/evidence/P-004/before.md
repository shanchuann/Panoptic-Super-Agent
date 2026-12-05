# P-004 修复前复现

## 基线

本轮从 [#110 合入后的主分支](https://github.com/shanchuann/Panoptic-Super-Agent/pull/110) 开工，Windows、Node 24.22.3、pnpm 11.28.5。冻结锁安装通过。与全量 GUI 复跑所用源码树逐文件比对，只有 U-001b 的评审证据文字不同。该次 GUI 为 11,902 项通过、0 项失败、7 项既有跳过，跳过名单与原基线一致。增加的两项来自收件箱回归。

## 复现结果

在隔离的正式 PCS Web 配置下启动 `--pcs web`，使用仓库页内目录选择覆盖。首次从左栏新建项目，选择未登记的 `Release showcase` 目录。图谱出现项目节点，输入框超过 5 秒仍禁用。页面没有错误提示，控制台没有警告。刷新一次，同一项目的输入框变为可编辑。

- [冷启动时输入框禁用](before-sidebar-disabled.jpg)
- [同一项目刷新对照](before-sidebar-reload.jpg)

Host 已将该项目及所属主会话写入项目登记和工作区记录，项目与工作区分别指向同一个 Session。输入框的 DOM 为 `contenteditable="false" data-phase="inert" aria-disabled="true"`，可访问名称及占位符均为“选择一个工作区开始”。主对话外层为 `data-phase="active"`，没有打开其他主面板。刷新后是 `contenteditable="true" data-phase="plain"`，占位符为“发消息或创建任务, / 调用指令, @ 文件或对话”。

`DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-create.e2e.ts --maxWorkers 1` 同时覆盖书架与左栏首次建项。书架用例通过，左栏用例在第 5 秒仍找不到可编辑输入框，Host 已登记该项目的主会话。首次用例曾误把书架创建按钮限定在 `main` 内。修正为共享页头区域后才得到上述结果。

## 首个断点

临时客户端日志显示，首个工作区进入列表时，已经挂载的图谱先发起该项目的 `openProjectTrace`。此时 `primaryWorkspace` 与主会话引用均未设置。目录回调随后执行 `showProjectGraph`，其快照已经包含新项目且 `activePanelId` 为 `null`。所以本次没有选到其他项目。

`showProjectGraph` 在主对话面板已经可见时仍调用 `selectPanel(null)`，后者同步取消正进行的导航。Host 成功返回新会话时，`navigation.aborted` 已为真，`replaceMain` 没有执行。图谱的工作区 ID 未再变化，因此没有重新打开会话。没有选中会话使输入框进入 `inert`，未触发模型阻止或创建失败提示。

| 事件顺序 | 观察结果 |
|---|---|
| 图谱开始打开项目 | 目标是新工作区，`primaryWorkspace` 和主会话引用均为空 |
| 目录完成回调 | 快照中已有新工作区，`activePanelId = null` |
| 再次选择当前面板 | 新工作区的会话导航立即被取消 |
| Host 返回创建结果 | 返回已登记的主会话 ID，取消信号已为真 |
| 输入框 | `contenteditable=false`，`data-phase=inert` |

## 对照

另一个独立的正式实例中，从书架首次建项后直接发送探针，项目节点显示真实模型回复 `PCS-COMPOSER-OK`。已有项目时从左栏创建第二个项目也能直接发送，回复 `PCS-SIDEBAR-OK` 落在第二个项目。用书架重新打开第一个项目，原回复仍可见。
