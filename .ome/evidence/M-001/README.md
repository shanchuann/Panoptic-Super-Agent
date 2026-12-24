# M-001 项目记忆与来源核对

本轮基线为 #159 合入后的主线。按[验收清单](acceptance.md)验证显式保存、跨会话查找、来源、遗忘和停用。设计分支 `codex/design-super-agent-v2` 的 ADR-0005 D7 要求启用自动注入前先做至少一周的影子观察。PCS Web 启用显式工具，默认不注入。隔离测试单独打开注入。短时实验不能代替一周观察。

## 权限与可追溯性

- [会话控制器](../../../packages/api/session-controller/src/memory.ts)只在项目主会话提供写入、置顶和遗忘。所有者在关联的其他顶层会话可搜索当前项目。子会话、种子会话和嵌套程序无法代替所有者。显式项目决定仍走原接口。
- 申请保存时，控制器先核对本回合已落盘的所有者消息及原文摘录，再显示摘要和摘录。批准后重新核对来源、主会话归属和计划状态。计划待审时禁止提交变更。客户端复用原有输入区和[审批卡片](../../../packages/client/ui-user-questions/src/client/MemoryApproval.tsx)。
- [记忆服务](../../../packages/workspace/memory/src/index.ts)将事实和摘录一起写入独立的 `memory` v1 域。召回时返回 `evidence_id` 与来源会话、事件序号。检索先限定项目，再按置顶、匹配和时间排序。只在已知容量和配置预算内注入完整摘要。原文不随摘要注入。
- 遗忘时用无正文回执替换事实和摘录，销毁内存中的全文索引。之前已保存的会话消息、工具回复、已注入的上下文与备份有各自的保留策略。删除项目后清除该项目的事实和回执，重启时按项目域的删除记录补做。禁用记忆仍执行隐私清理。

## 本地验证

原工作区读取依赖目录时无响应。使用同一提交的独立工作树和 `pnpm install --frozen-lockfile`，完成供应链与 hooks 检查。测试数据在临时目录，构建和回放限制为单个工作进程。所有样本独立于 M5。

跨会话用例在主会话逐条确认图表颜色、工具栏颜色、摘要长度、时区和侧栏宽度。关闭宿主并在同一临时工作区重新启动后，用另一个会话检索，五项均命中，五个引用均可定位到原消息。首次 Web 回放 3/6 通过。其余三个场景分别涉及压缩日志、外层程序审批和 PCS 工作区入口。

复验读取原生 `session.v4.jsonl.zstd`。逐帧解压，没有残帧，首行版本为 4，事件含 `surfaceOp: append`，运行时上下文与模型请求一致。首次解压后的断言漏列该字段，按已发布格式补齐后通过。外层 `run_code` 获得一次同意后，嵌套写入在记忆确认前被拒绝。中文界面通过 PCS 主会话进入，Escape 取消后没有写入，点击保存出现一条事实，遗忘后只剩回执。

| 本地范围 | 结果 |
|---|---|
| 记忆、提问与审批组件 | 最初重复注册输入区导致 3 项失败。合并到单一入口后 11 个文件 209/209 通过。包括损坏记录、未知提交结果、停用恢复、在途写入与删除交错、重启补清理。 |
| 工作区、控制器和运行上限 | 4 个文件 205/205 通过。 |
| 验证窄屏并调整测试同步后 | 侧栏和 SQLite 9 个文件 81/81 通过。此批与首批有重叠。 |
| 项目记忆 Web | 首次 3/6，修订后原失败项 2/3，最后补测格式和两种语言 3/3 通过。六个记忆场景与一项窄屏布局均有通过记录。 |
| 主流程回放 | 7/7 通过，覆盖计划确认、PTC 计划、Worker 上下文、协作开关、进入时按需加载与侧栏恢复、成员权限。 |
| 受影响文件 lint | 初次 24 条诊断中 3 条来自新增测试。改用显式同步值后 19 个文件剩 21 条，其中项目对话回放 14 条、项目会话控制器 3 条、项目注册表 4 条。按 `git diff -U0 origin/main` 判定新增行 0 条。 |
| 文档及类型 | 10 对指定双语文档、配置与生成图、导出注释、1,241 个客户端源码的本地化、持久化 65 个根与 18 条历史记录匹配。新增插件清单已生成并复验。 |

构建产物 8/8 通过。补全 Web 回放后再次运行聚合检查，Host 与客户端 2/2 通过。原生 Windows 检出将 Git 模式 120000 的 `apps/cli/tests/profiles/acp/cordis.yml` 存成了普通指针文件，该账户无法创建软链接。`pnpm run verify-cordis-config` 只在此处失败。独立验证树临时使用目标 `snapshots/acp/escalation-approved/cordis.yml` 的原始字节复验，299/299 通过，随后恢复指针。原工作区的链接文件未改动。

完整文档检查识别出新服务图的中文配对尚未同步。更新图和服务表后，10 对受影响文档均通过。CLI 帮助首次检查在 ACP 启动时超时，复验期间也出现 Web 启动超时。在独立目录限制为单核后，原命令及原时限下 7 份帮助全部符合源码。

完整 `pnpm run doc-sync` 首轮 37 项通过、6 项失败。新包中文标题改为“开发备注”后，`scripts/doc-standard.spec.ts` 复验 23/23。报告与交接中新增的提交号改用 PR 与设计分支名。其余问题涉及 58 处旧链接、10 篇 ADR 和上游 README 的双语配对、历史交接与实验记录的提交号和旧术语。全仓检查仍有失败。

## 真实模型

[原始计量](live-memory.jsonl)使用 PCS 既有 OpenCode Go 凭据引用和 `deepseek-v4.1-flash`。临时项目仅允许主会话提议 `memory_write`，第二个会话仅允许 `memory_search`。夹具只同意一次与指定图例颜色句子完全一致的摘要及摘录。保存后由另一会话按图例查找，模型回复了正确颜色。夹具通过服务删除测试数据。没有复制密钥。审批由脚本在此用例中代答，真实用户操作由独立浏览器回放验证。

| 操作 | 调用数 | 未缓存输入 | 输出 | 缓存读取 | 总词元 | 耗时 |
|---|---:|---:|---:|---:|---:|---:|
| 写入 | 2 | 11,156 | 186 | 12,032 | 23,374 | 11,326 ms |
| 查找 | 2 | 9,263 | 79 | 11,008 | 20,350 | 7,547 ms |
| 合计 | 4 | 20,419 | 265 | 23,040 | 43,724 | 18,873 ms |

`approved` 表示到该次记录为止已确认写入，`recalled` 表示该次回复中是否有颜色名称。保存时要求只回复 OK。这是一组真实交互，不能据此推算总体检索准确率。

## 界面

[桌面确认](decision-1120.png)、[390 像素确认](decision-390.png)和[葡萄牙语触屏导航](actions-390-pt.png)由隔离的 Chromium 生成。窄屏首次走查发现底栏最后一个图标被裁切。调整按钮间距和左栏长标签换行后，六个图标在首次展示和键盘聚焦时均完整可见。点击区域至少为 32 × 32 CSS 像素，确认卡没有横向滚动。

## 复验命令

```powershell
$env:DSH_GATE_CONCURRENCY='1'
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run build:check
pnpm exec vitest run --maxWorkers=1 --testTimeout=30000 packages/workspace/memory/tests packages/client/ui-user-questions/tests packages/client/ui-approval/tests --reporter=default
pnpm exec vitest run --maxWorkers=1 --testTimeout=30000 packages/api/session-controller/tests/agent.host.spec.ts packages/workspace/workspace/tests/workspace.spec.ts packages/api/workspace-controller/tests/workspace-controller.host.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts --reporter=default
pnpm exec vitest run --maxWorkers=1 packages/workspace/memory/tests packages/client/ui-sidebar/tests --reporter default
$env:DSH_SNAPSHOT='replay'
$env:PCS_MEMORY_EVIDENCE_PATH=(Resolve-Path .ome/evidence/M-001).Path
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'project memory' --reporter verbose
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'durable runtime context|denies nested project memory|localized project memory' --reporter verbose
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts -t 'durable runtime context|localized project memory|all workspace actions' --reporter verbose
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-conversation.e2e.ts apps/web/tests/project-workbench.e2e.ts -t 'requires review only|routes literal PTC plan|routes a single text Worker|keeps the standard project journey|applies confirmed member permissions|loads the roster|answers a project clarification' --reporter verbose
pnpm run verify-translation-pairing packages/workspace/memory/README.md packages/workspace/README.md packages/workspace/workspace/README.md packages/bundle/web-app/README.md packages/api/session-controller/README.md docs/subsystems/workspace.md packages/client/ui-user-questions/README.md packages/client/ui-approval/README.md packages/client/ui-sidebar/README.md docs/capability-seams.md
pnpm run verify-cli-help
pnpm run verify-plugin-packages
pnpm run verify-persistence-changes
pnpm run verify-client-ui-i18n
pnpm run verify-export-jsdoc
pnpm run verify-cordis-config
pnpm run doc-sync
$env:DSH_OXLINT_THREADS='2'
$pcsFiles = @(git ls-files -m -o --exclude-standard -- 'packages/**/*.ts' 'packages/**/*.tsx' 'apps/**/*.ts' 'scripts/**/*.ts' | Where-Object { Test-Path -LiteralPath $_ })
pnpm exec tsx scripts/run-oxlint.ts --format=json $pcsFiles
```

以下单条用例会使用本地 PCS 已配置的真实模型。只在获得用量授权的环境执行。

```powershell
$env:DSH_SNAPSHOT='replay'
$env:PCS_LIVE_OPENCODE_GO='1'
pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/pcs-live.e2e.ts -t 'confirmed project memory' --reporter=verbose
```
