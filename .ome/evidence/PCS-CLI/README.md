# PCS 命令入口与首次启动

2026-12-24 在 #160 合入的主线上按[验收清单](acceptance.md)检查。源码用 `pnpm pcs`，安装后用 `pcs`。例如 `pnpm pcs acp --help` 与 `pcs acp --help` 都显示 `Usage: pcs --profile acp`。命令、版本例外、启动器和 Python 使用方法见[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.3/pcs-commands/guide.zh.md)。浏览器和桌面使用同一组插件配置。npm 包名、插件清单键、SDK 私有运行时、其他程序的名称与历史证据保留各自原值。

## 帮助与配置安全

[产品入口](../../../apps/cli/src/pcs.ts)与[内部运行时](../../../apps/cli/src/bin.ts)共用[参数分派](../../../apps/cli/src/run-cli.ts)。已安装命令和源码命令分别实测了 ACP 帮助。启动和帮助检查使用隔离目录，未在凭据库中写入模型密钥。

首次查看内置帮助只创建一次性配置。实测发现 Node 26 在退出中仍有插件申请存储，原先会在应用目录留下空文件夹，Web 还会打开记忆数据库。现在 Loader 在挂载前保留主目录，延迟求值沿用该目录。Web 数据库和记忆服务等到 `webStartup` 再启用。常规清理完成后解除退出处理器，关闭超时时用同步清理收尾。外部强制终止进程或断电仍可能留下系统临时目录。

同名自定义配置的替换使用现有文件锁。Windows 上两个非空目录直接替换曾等待 180341 毫秒才返回 EPERM。复验覆盖目标已重建、检查之后被重建、正常回滚、恢复也失败时保留暂存路径，以及两个独立进程同时发布。两进程均退出 0，最终目录为完整模板。

## 本地复验

Windows 主检出在读取依赖目录时出现阻塞。后续在同一基线的独立检出运行，按变更清单和文件摘要核对。工作区使用 Node 24.15.0 与 pnpm 11.28.5，另用系统 Node 26.15.1 检查实际命令。以下各组有重叠，不能相加。

| 检查 | 结果 |
|---|---|
| `pnpm exec vitest run --maxWorkers=1` 配置初始化、启动、参数、入口策略、帮助生成、版本兼容与 SDK | 首轮 248/249，入口全仓扫描超时。单独检查命令成功，默认时限复跑入口 15/15。补齐生命周期后重跑 app-boot、初始化及已解析配置 123/123。 |
| `pnpm run verify-application-entrypoints` | 通过。测试拒绝旧命令示例、重复入口及将产品脚本指向内部运行时。 |
| `pnpm run build:artifacts` 和 `pnpm run build:check` | 最终构建 8/8，Host 和 Client 聚合 2/2。 |
| `pnpm exec vitest run --config vitest.expected.config.ts --maxWorkers=1 apps/cli/tests/web-browser-open.expected.e2e.ts apps/cli/tests/dump-config-schema.expected.e2e.ts` | 首轮漏改了一个旧错误前缀匹配，修订后 15/15。再加 plugin-compatibility 与 public-url 两组实测，四组共 26/26。 |
| `DSH_SNAPSHOT=replay` 下的 `vitest.web.config.ts` | 选择 plugin-install-github、plugin-manager 与 smoke-real 中的镜像安装、缺失插件和真实启动器请求。首次 3/4，Windows 路径在 ARIA 中被转义，修订该用例的临时路径后复跑 1/1。没有刷新其他快照。 |
| `pnpm run verify-client-ui-i18n`、指定文件的 `verify-translation-pairing` 与 `verify-upgrade-guides` | 1241 个客户端源文件、109 个变更配对和升级指南均通过。 |
| 发布与 Python | 发布测试 140 通过，4 跳过。Python 专项 9 通过。另有 5 项 POSIX 可执行位检查在 Windows 上失败，基线与本次失败项相同。 |
| 构建后入口与帮助 | `vitest.e2e.config.ts` 的 `built-bin.e2e.ts` 15/15。另核对 21 条启动断言，覆盖五个内置 profile 的两种帮助写法、根帮助、插件、错误返回值、数据目录与版本。七份帮助页均与生成结果一致。 |
| `pnpm run verify-cordis-config` | Windows 检出将 ACP 测试软链接保存成路径文本。按 Git 的链接目标临时读取对应 YAML 后，原检查通过 299/299。复原后该路径无 Git 差异。 |

## 全仓检查的限制

`pnpm run doc-sync` 在主检出完成前 23 项时遇到文件访问阻塞。独立检出用同一检查器从第 24 项继续，前段 21 项通过，后段 17 项通过。原先 `docs/testing.md` 超出一词，精简后 `verify-doc-budgets` 复跑 7/7。仍有 40 处已移除工作流等历史链接、10 篇缺少双语配对的 ADR、15 处历史提交号、19 处旧术语。没有改动冻结的历史记录。

`pnpm run hygiene` 首轮 14 项通过、9 项失败。除上述 Cordis 配置以外，Windows 的 Git 文件列表超过子进程缓冲，NodeNext 目录符号链接创建被系统拒绝。其他失败涉及已有 BeUI 许可与类型断言、记忆包产物、源码目录与可选包分类、实验团队包的类型依赖、聊天包未使用的资源导出，以及 Python 运行时未声明会话控制器间接依赖的工作区变更包。这些不在命令迁移范围内。

116 个变更的 TypeScript 文件通过类型感知 lint 的本次新增行检查。全文件检查仍报告 `apps/web/tests/server-restart.e2e.ts` 第 227 行的旧非空断言。该文件本次只改第 44 行对启动前缀的匹配。

## 实际页面

通过 `pnpm pcs web --patch apps/web/tests/pin-browse-picker.overlay.yml` 启动，指定回环地址、随机端口、禁用自动开浏览器的选项和已读欢迎提示的临时补丁。使用全新数据目录，不向模型发请求。确认 Web 正常启动后才有记忆数据库。先前截图截到加载动画，后改为等待实际设置对话框，点选稍后配置再检查工作区。Chromium 在 [1440 像素](entry-1440.png)与 [390 像素](entry-390.png)下页面宽度都等于视口，均无页面异常，观察到 16 与 13 个按钮。[窄屏首次配置](first-run-390.png)无密钥内容。关闭后回环监听结束。
