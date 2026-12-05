# C-002a 只读工作台验收

工作台读取 Host 加载的插件提供的只读投影。随产品交付的配置没有投影提供方，入口默认不显示。浏览器使用测试插件提供投影，复用工作区主对话输入框。真实成员守卫、运行与恢复由 [C-002b](../../tasks/C-002b.md) 验收。

## 验收场景

- 投影未加载时仍可进入图谱，只有一个输入框。Host 加载测试插件后，工作台位于收件箱与看板之间。按 Enter 打开工作台，可往返既有时间线。卸载测试插件后返回图谱，输入框仍可用。
- 浏览器注入 201 条测试事件，等待 1 秒内出现最新事件，验证仅显示最近 200 条。测试任务从阻塞切到完成时同样要求 1 秒内更新。
- 通过键盘打开任务详情并检查写域，Escape 关闭并归还焦点。680px 窗口以单栏显示，可按成员筛选事件且没有横向溢出。
- 组件测试覆盖事件顺序、筛选、下钻、加载、空、错误、离线和不可用状态。

## 证据

Windows 上在与 `main@e4bab65e` 树相同的预合流底稿运行。Vitest 浏览器使用 `DSH_SNAPSHOT=replay` 和单 worker。 [1680px 三栏](workbench-1680.png)、[680px 单栏与成员筛选](workbench-680.png)。

| 命令 | 结果 |
|---|---|
| `pnpm run verify-client-ui-i18n` | [1,227 个 Client UI 文件通过](logs/workbench-i18n.txt) |
| `pnpm run verify-doc-budgets` | [7 篇受限文档通过](logs/workbench-doc-budgets.txt) |
| `pnpm run verify-translation-pairing packages/client/ui-sidebar/README.md packages/client/ui-workspace/README.md` | [2 对通过](logs/workbench-pairing.txt) |
| `pnpm exec vitest run packages/client/ui-workspace/ packages/client/ui-sidebar/ --maxWorkers=2` | [首次 611 通过、1 条旧词表断言失败](logs/workbench-unit-first.txt)；同步「workspace」后，[复跑 612 条通过](logs/workbench-unit.txt) |
| `pnpm run typecheck` | [5 项通过](logs/workbench-typecheck.txt) |
| `pnpm run build` | [10 项通过](logs/workbench-build.txt) |
| `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts` | [1 条通过](logs/workbench-browser.txt) |

容量测量单独记录在 [容量实测](README.md)。协作价值基线在 1b 完成后运行。

## 评审复验

测试夹具现在指向一个已保存的会话，浏览器分别从成员入口和具体消息定位记录，返回工作台后继续使用主对话。工作台任务详情与收件箱共用可滚动正文；860×320 下通过 Tab 进入正文、PageDown 滚动，并通过 Escape 恢复任务入口的焦点。 [成员记录](workbench-reviewer.png)、[短窗口任务详情](workbench-details-860x320.png)。

- `pnpm run build`：[10 项通过](logs/workbench-review-build.txt)。
- `DSH_SNAPSHOT=replay` 下单 worker 回放：[工作台 1/1](logs/workbench-review-web.txt)、[收件箱 3/3](logs/workbench-review-inbox.txt)。
- `pnpm exec vitest run packages/client/ui-workspace/ packages/client/ui-sidebar/ --maxWorkers=2`：[25 个文件、612 条通过](logs/workbench-review-unit.txt)。
