# P-004 修复后复验

目录选择回调在主对话已经可见时保留正在打开的主会话。图谱继续根据工作区快照启动会话。离开书架等其他面板时，面板切换仍会使先前的导航失效。见 [DEC-37](../../DECISIONS.md) 和 [故障定位](before.md)。

| 检查 | 结果 |
|---|---|
| `pnpm install --frozen-lockfile` | 通过 |
| `pnpm exec vitest run packages/client/ui-workspace/tests --maxWorkers 1` | 16 个文件、536 项通过 |
| `pnpm run build` | 10 项构建门禁通过 |
| `pnpm run verify-client-ui-i18n` | 1,225 个客户端源文件通过 |
| `pnpm run typecheck` 与 `pnpm run build:check` | 分别 5 项和 2 项通过 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-create.e2e.ts --maxWorkers 1` | 书架和左栏冷启动各通过 1 项，5 秒内可编辑，首条消息由新项目主会话接收并显示回复 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-conversation.e2e.ts --maxWorkers 1` | 首轮 18 项通过，节点历史用例点击“插件”时超时。以 `-t 'previews a project node'` 单独复跑通过，其中两条半像素断言分别在各自用例通过 |
| `pnpm exec vitest run packages/client/connection/tests/binary-rpc.host.spec.ts packages/client/ui-sidebar-documentpreview/tests/markdown-body.client.spec.tsx --maxWorkers 1` | 两个文件共 59 项通过 |
| `pnpm run test:gui --maxWorkers 3` | 11,901 项通过、1 项 YAML 预览等待超时、7 项既有跳过，耗时 738.56 秒 |
| `pnpm exec vitest run packages/client/ui-directory-picker-browse/tests/directory-browser.client.spec.tsx --maxWorkers 1` | 82 项通过 |

工具栏断言的测量值及容差见 [几何基线](toolbar.md)。

首次全量 GUI 运行记录到 HTTP 桥接的 `preserves none configuration through the HTTP bridge` 和文档预览的 `renders leading YAML frontmatter as fields instead of a heading` 失败。该次运行未输出完整统计，两个文件在上表复跑全部通过。完整复跑仅复现了文档预览第 139 行的 `Timed out in waitUntil!`。同一用例在 [U-001b 全量试跑](../U-001b/review.md) 已出现相同超时。按用例全名核对，跳过名单一致。

另一次以 `--maxWorkers 2` 运行时出现 YAML 预览、HTTP 桥接和目录地址栏编辑三条失败，发现后停止该次运行。三个文件与主分支的内容一致，分别单跑全部通过。

`pnpm run doc-sync` 原始结果为 38 项通过、5 项失败。CLI 帮助检查单独复跑通过。将复现文档中的基线提交改为 PR 链接后，仓库引用门禁复跑只报告之前已有的三处引用。README 的双语校验通过。全库仍有既有链接、翻译配对、历史引用和术语问题。

## 正式 Web 冷启动

Windows 上使用全新 PCS 配置目录、未登记的测试目录和页内目录选择覆盖。从左栏新建项目并点击“打开”后，浏览器在 1,265 毫秒内观察到可编辑输入框，未刷新页面。首条消息通过真实模型返回 `PCS-FIRST-MESSAGE-OK`，可在该项目节点的记录中读取。

- [浅色输入框](after-sidebar-light.jpg)
- [首条消息已提交](after-sidebar-reply.jpg)
- [修复前后 GIF 与深色截图](https://github.com/shanchuann/Panoptic-Super-Agent/pull/112)
