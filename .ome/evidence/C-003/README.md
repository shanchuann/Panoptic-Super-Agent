# C-003 协作室与本机登记

本次修改基于合入 #157 后的主线和[验收清单](acceptance.md)。设计依据为 `codex/design-super-agent-v2` 中的工作台第 16 节、C-003 和 DEC-50。浏览器使用专用临时工作区和 PCS 目录。

## 进入和退出

普通启动和项目图谱不请求协作记录。所有者打开协作室后，侧栏收起并读取当前房间的登记。入场时只保留可退出的顶栏，输入框在加载完成后出现。标题沿用 PCS 启动页的 9px 模糊渐显和上移动画，第二个词和房间名称依次出现。减少动态效果时直接显示读取结果。加载期间退出会取消请求，重新打开后旧请求不能改写新房间。

工作区历史和成员对话属于同一次进入。切换标签、查看历史和刷新运行记录复用登记结果。顶栏「退出」回到项目并展开左栏，跨断点也可操作。看板和收件箱沿用项目导航。

## 数据与权限

- 房间的已读位置、回复、点名、本地邀请和移除由项目审计折叠。所有操作绑定当前 Lead 和本机所有者，线程不更新任务。收件箱与侧栏使用同一待处理计数。
- 原生成员从已授权项目的投影读取。名册拒绝重复姓名、旧身份重新加入和移除正在工作的成员。历史保留发言人姓名。邀请接受使用工作区内修改权限。执行仍走项目 Run、原审批与执行账本。
- 读取本机注册信息沿用 #146 的本机配置和当前项目的登记数据库，仅读取名称、标识和登记状态。浏览器收不到地址、凭据或可执行路径。读取失败时可重试。该步骤不启动本机进程。真实 CLI 的只读评审、消息和重启恢复另列阶段 II。
- 房间筛选仅处理授权投影中已投递消息的有界摘要与当前 Lead 的房间回复。工具结果、私有思考与其他房间不参与。搜索范围是当前投影的最近 200 条事件和保留的线程记录。

## 验证

### 本地检查

这些批次有重叠，分别列出结果。浏览器在 Chromium 和独立临时目录运行，使用固定模型响应。本轮新增的登记、动画、房间消息及成员操作检查没有使用 M5 题目或真实模型。

| 范围 | 结果 |
| --- | --- |
| 项目域、工作区 Host、Agent Teams、路由、运行上限 | 9 个文件，322/322 通过。包括本机配置、断开、旧心跳、损坏、重试、取消、当前项目隔离以及浏览器返回值不含地址与凭据。 |
| 工作区及输入组件 | 第一批 43 个文件，855/855 通过。补测审批、引用、会话、侧栏、设置、BeUI 和工作台 119 个文件，2,586/2,586 通过。 |
| 入口及撤销读取、侧栏宽度、跨断点、成员建议、启动与目录 | 7 个文件，105/105 通过。包括加载中退出、迟到结果和重试。 |
| Chromium 回放 | 首次 71/78。修复三项自动评审的等待条件、一项 Worker 回执竞态、两项旧接口和一项成员移除后的引用断言后，选取 13 项复验，12 项通过，包含首次失败的七项。剩余的成员权限用例第一次等待到 Lead 的结束事件。入场与线程复跑 2/2 通过，权限用例改为按成员会话等候持久化后单独复跑 1/1 通过。 |
| 构建 | 工作区构建 8/8，Host 和客户端聚合检查 2/2。 |
| 类型与文档 | 持久化 65 个根与 18 条历史匹配。Session v4 未变。文档图、客户端文案 1,240 个文件、导出注释、CLI 帮助 7 页、配置、Cordis、检查和客户端槽位四个目录、416 个包的摘要、29 对受影响的双语文档复核通过。 |
| 全仓文档 | `pnpm run doc-sync` 初次 34/43。CLI 帮助单独复验通过。同步 Cordis 目录、检查目录和配置目录并缩短摘要后，四项分别通过。删除本轮证据的提交号后，仓库引用复验只剩历史行。旧工作流相对链接、缺失双语配对、历史提交号和旧术语仍失败。文档站点检查通过。 |
| 类型感知 lint | 91 个文件，修改后仍有 55 条诊断。逐行对照主线，新增行 0 条。保留既有诊断。 |

采用 Host 私有的成员身份与首条消息投影后，团队专项 5 个文件、118/118 通过，重新构建后的完整工作台回放 9/9 通过。覆盖子会话继承边界、消息入队和移除、冷恢复、退出、取消和成员权限。

### 命令

```powershell
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 packages/workspace/workspace/tests/workspace.spec.ts packages/api/workspace-controller/tests/workspace-controller.host.spec.ts packages/experimental/agent-team/tests packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/api/session-controller/tests/router.host.spec.ts
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 packages/client/ui-approval/tests packages/client/ui-reference/tests packages/client/ui-sidebar/tests packages/client/ui-conversation/tests/conversation- packages/client/ui-chat/tests/chat- packages/client/ui-settings/tests packages/client/ui-primitives/tests packages/client/ui-workspace/tests/project-workbench packages/experimental/client-ui-agent-team/tests
pnpm exec vitest run --maxWorkers=1 --testTimeout=30000 packages/client/ui-workspace/tests/project-inbox.client.spec.tsx packages/client/ui-workspace/tests/project-workbench.client.spec.tsx packages/experimental/client-ui-agent-team/tests/addressing.client.spec.ts packages/client/ui-layout/tests/layout-store.client.spec.ts packages/client/ui-layout/tests/service.client.spec.ts packages/boot/app-boot/tests/profile.spec.ts packages/host/directory-picker-browse/tests/service.spec.ts
$env:DSH_GATE_CONCURRENCY='1'
pnpm run build:artifacts
pnpm run build:check
$env:DSH_SNAPSHOT='replay'
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-board.e2e.ts --reporter verbose
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-board.e2e.ts --reporter verbose -t 'routes a single text Worker|loads the roster|keeps room replies|keeps the standard project journey|routes a draft|lets a project owner|shows a project task|applies confirmed|records a member write|stops a member|checks Standard review boundaries for (readonly|invalid|sensitive)'
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t 'loads the roster|keeps room replies|applies confirmed member permissions' --reporter verbose
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t 'applies confirmed member permissions' --reporter verbose
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 packages/experimental/agent-team/tests
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts --reporter verbose
pnpm run verify-persistence-changes
pnpm run gen-doc-graphs
pnpm run verify-doc-graphs
pnpm run doc-sync
pnpm run verify-cli-help
pnpm run verify-cordis-catalog
pnpm run verify-cordis-inspect-catalog
pnpm run verify-config-catalog
pnpm run verify-package-readme-summaries
pnpm run verify-repository-references
pnpm run verify-export-jsdoc
pnpm run verify-client-ui-i18n
$pairs = @(git diff --name-only --diff-filter=ACMR origin/main -- 'packages/*/*/README.md' 'docs/*.md' 'docs/subsystems/*.md' | Where-Object { $_ -notlike '*.zh.md' })
pnpm run verify-translation-pairing @pairs
$env:DSH_OXLINT_THREADS='2'
$pcsFiles = @(git diff --name-only --diff-filter=ACMR origin/main -- 'packages/**/*.ts' 'packages/**/*.tsx' 'apps/**/*.ts' 'scripts/**/*.ts' | Where-Object { Test-Path -LiteralPath $_ })
pnpm exec tsx scripts/run-oxlint.ts --format=json $pcsFiles
```

为回放设置 `PCS_ROOM_EVIDENCE` 为独立截图目录。以下画面都是隔离的示例项目。

| 场景 | 观察 |
| --- | --- |
| [入场中间帧](room-reveal-zh.png) | 首次入场将动画暂停在 320 毫秒截图，随后继续播放。左栏收起，输入框和底部工具栏隐藏。 |
| [进入后](room-zh.png) | 标题、已登记名称、成员列表、群聊和输入框可用。项目正常启动时查询次数为零，进房后一次，切页和历史往返不增加读取次数。 |
| [退出](room-exit-zh.png) | 退出回到项目，恢复左侧栏。窄屏退出和减少动态效果的再次进入也由回放验证。 |
| [讨论](room-thread.png)与[收件箱](room-inbox.png) | 直接回复、点名和键盘返回。处理后总数恢复为零。 |
| [桌面筛选](room-desktop.png)与[窄屏深色](room-narrow.png) | 成员、日期与关键词组合，回复计数与输入框之间保留操作空间。 |
