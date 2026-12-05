# U-004 工作区词汇、滚动条与任务详情验收

2026-12-05，Windows，Chromium 158，Web 使用仓库的无密钥夹具与 `DSH_SNAPSHOT=replay`。改动基于 P-005 的 `codex/p1-run-limits`。术语见 [DEC-39](../../DECISIONS.md)。

- 书架、侧栏、图谱、时间线、看板、收件箱、主对话和设置里的界面文案使用工作区词汇。领域 `project` 标识与持久化格式保持原样。
- Chromium/WebKit 滚动条宽 8px，透明轨道和分轴端距，滑块随浅色、深色和强调色变化。支持悬停的精细指针设备才使用 hover 滑块色。Firefox 继续用标准 `thin` 几何。
- 看板与收件箱共享任务详情。弹窗宽度上限 640px，正文独立滚动。860×320 时，滚动到证据与产物区后，关闭按钮仍留在原位。Escape 关闭后焦点回到打开任务的按钮。

## 浏览器截图

截图取自收件箱单文件复跑的一个 Chromium 会话。Playwright 启动时移除了隐藏滚动条的默认参数。浅色短视口截图滚到了正文底端。深色和强调色截图显示正文起始位置。自定义强调色由夹具设置 `#a94c90` 的主题属性，不写用户偏好。

| 视口 | 配色与取景 |
|---|---|
| 1280×720 | [浅色、640px 任务详情](details-light-1280.png) |
| 860×320 | [浅色、正文滚至底端，关闭按钮可见](details-light-860.png) |
| 860×320 | [深色、任务详情滑块](details-dark-860.png) |
| 860×320 | [深色和自定义强调色、任务详情滑块](details-accent-860.png) |
| 860×320 | [无证据的收件箱任务，正文显示键盘焦点](details-keyboard-860x320.png) |

## 键盘滚动复验

同一条无证据的任务在 1680×900 时不会把无需滚动的正文加入 Tab 顺序；缩至 860×320 后，Tab 从关闭按钮进入以标题命名的正文，ArrowDown、PageDown 和空格均可滚动，Shift+Tab 回到关闭按钮，Escape 回到任务入口。滚动期间关闭按钮保持原位，弹窗仍以 640px 为宽度上限。

| 命令 | 结果 |
|---|---|
| `pnpm exec vitest run packages/client/ui-workspace/ --maxWorkers=2` | [536 条通过](logs/keyboard-client.txt) |
| `pnpm exec vitest run --maxWorkers=1 packages/client/ui-primitives/tests/modal-layer.client.spec.tsx` | [11 条通过](logs/keyboard-modal.txt) |
| `pnpm run build` | [10 项通过](logs/keyboard-build.txt) |
| `pnpm run typecheck` | [5 项通过](logs/keyboard-typecheck.txt) |
| `DSH_SNAPSHOT=replay` 下 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-inbox.e2e.ts` | [3 条通过](logs/keyboard-inbox.txt) |

## 本地检查

Web 命令均在 `DSH_SNAPSHOT=replay` 下逐文件运行。项目脚本通过 `pnpm exec node --version` 确认为 Node 24.15.0。链接指向命令原始输出。

| 命令 | 结果 |
|---|---|
| `pnpm run verify-client-ui-i18n` | [通过，1,225 个源码文件](logs/01a-i18n-final.txt) |
| `pnpm run verify-doc-budgets` | [通过，7 篇受限文档](logs/02-doc-budgets.txt) |
| `pnpm run typecheck` | [通过，5 项检查](logs/03-typecheck.txt) |
| `pnpm run build` | [通过，10 项检查，包含产物构建与 Host、Client 聚合检查](logs/07-build.txt) |
| `pnpm exec vitest run packages/client/ui-theme packages/client/ui-workspace packages/client/ui-sidebar` | [首次 1,844 通过，2 条文档预览用例超时](logs/04-client.txt)。Vitest 的前缀过滤同时选中了 `ui-sidebar-documentpreview`。 |
| `pnpm exec vitest run --maxWorkers=1 packages/client/ui-sidebar-documentpreview/tests/document-preview-license-bundle.client.spec.ts packages/client/ui-sidebar-documentpreview/tests/markdown-body.client.spec.tsx` | [单 worker 复跑，17 条通过](logs/04a-documentpreview-serial.txt) |
| `pnpm exec vitest run --maxWorkers=1 packages/client/ui-theme/tests packages/client/ui-workspace/tests packages/client/ui-sidebar/tests packages/client/ui-settings-account/tests/sign-in-dialog.client.spec.tsx packages/client/ui-settings-account/tests/account.client.spec.tsx` | [48 文件，868 条通过](logs/04b-client-serial.txt) |
| `pnpm run verify-translation-pairing` | [退出 1，15 项均为已有问题](logs/translation-pairing-final.txt)。复跑结果与收尾前的扫描逐行一致，未列出本次更新的记录。 |
| `pnpm run doc-sync` | [37 项通过，6 项失败](logs/09-doc-sync.txt)。文档站点构建和站点测试通过。失败包括既有链接、配对、历史提交引用和术语问题，以及 CLI 帮助子进程被终止、文档图生成内存不足。 |

每行 Web 文件或用例分别执行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1`，追加表中的文件路径与 `-t`（如有）。

| 文件和筛选条件 | 结果 |
|---|---|
| `apps/web/tests/project-board.e2e.ts` | [1/1 通过](logs/051-project-board.txt) |
| `apps/web/tests/project-create.e2e.ts` | [2/2 通过](logs/052-project-create.txt) |
| `apps/web/tests/project-inbox.e2e.ts` | [3/3 通过](logs/053b-project-inbox-matrix.txt)，覆盖浅色、深色和自定义强调色的任务详情。 |
| `apps/web/tests/project-conversation.e2e.ts` | [首次 17/18](logs/054-project-conversation.txt)，旧余额名称导致选择器超时。同步 locale 后，[单例 1/1](logs/054a-project-conversation-focused.txt)，[整文件 18/18](logs/054b-project-conversation-rerun.txt)。 |
| `apps/web/tests/chat-scroll-contract.e2e.ts -t "long scroll-away cycle"` | [原命令等待工具就绪文件超时](logs/061-scroll-away.txt)。[将 Git Bash 加入 PATH 后仍超时](logs/061a-scroll-away-git-bash.txt)。[临时埋点](logs/061b-scroll-away-diagnostic.txt)记录了 `UNKNOWN_TOOL`。Windows 的基础配置与标准预设注册 `pwsh`，该用例请求 `bash`。 |
| `apps/web/tests/chat-scroll-contract.e2e.ts -t "touch-style fling"` | [原命令同样在 Bash 夹具就绪处超时](logs/062-scroll-fling.txt)，与长对话用例共用工具夹具。 |
| `apps/web/tests/chat-scroll-contract.e2e.ts -t "long scroll-away cycle\|touch-style fling"`，临时 Windows 夹具 | [首次](logs/061c-scroll-away-pwsh-fixture.txt)已启动 PowerShell 工具，随后超时于 Bash 专用组件选择器。把工具行与展开控件定位切到 PowerShell 组件后，[两条几何用例通过](logs/063-scroll-geometry-pwsh-fixture.txt)，滚动断言保留。诊断改动已撤回。 |
| `apps/web/tests/onboarding-deepseek-config.e2e.ts -t 'stores a key write-only'` | [原用例失败于欢迎页](logs/08-onboarding-sign-in.txt)，夹具期待 DeepSeek Harness，而当前界面显示 Panoptic Super。临时只执行原用例中的登录快照片段，[通过 1 条](logs/08a-onboarding-sign-in-isolated.txt)。 |

提交钩子通过了五条更新的配对记录。原始输出按 UTF-8 文本归档，统一了换行和行末空白。

## 已知红基线

- `shortcuts.e2e.ts` 的两条 `opens, searches, and restores nested focus` 断言仍期待 `rgb(97,102,107)`。任务记录中的 Panoptic 次级文字颜色为 `#4b6386`。本次未复跑。
- 全量翻译配对仍报告 `docs/adr/` 下 10 个缺少中英配对的 ADR，以及 `docs/upstream/README.i18n.yaml` 的 5 个原有记录不一致。本次重新登记工作区、侧栏、主题和关联中英文文档的改动。
- 全量 `pnpm run test:web` 的已知红项是并行运行时的超时，涉及模型设置、设置外框、工作区管理、文件变更和组合发布等套件。本次采用逐文件单 worker 验证。
