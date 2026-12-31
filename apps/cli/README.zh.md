# `@deepseek-ai/dsh`

[English](README.md) | 中文

`pcs` 是唯一受支持的 Node 应用启动器；profile 由多个插件组合包 patch 层按顺序叠加而成，其上再应用用户自己的覆盖配置。SDK 与 ACP（Agent Client Protocol）都是 profile，而不是独立的公开可执行命令。Python 运行时 wheel 包中也包含同一个命令；SDK 默认使用 `sdk`，极简示例选择 `sdk-minimal`。[`src/args.ts`](src/args.ts) 负责命令语法，[`src/run-cli.ts`](src/run-cli.ts) 只加载选中的运行器。无效命令、来自其他模式的选项，以及致命的配置或启动错误都会以非零状态退出。

## 入口模式

运行 `pcs` 或在源码仓库运行 `pnpm pcs` 即可打开 PCS 工作区。原命令 `pcs workbench` 也使用同一份 Web 配置和 `PCS_HOME`（默认 `~/.pcs`）。可以用 `--profile` 明确指定其他配置。对尚未初始化的内置配置，单独查询帮助（如 `pnpm pcs acp --help`）使用一次性目录。启动器在关闭时移除该目录，关闭超时时由 Node 退出处理器清理。带补丁或显式初始化时按正常启动流程处理。

| 命令 | 用途 |
|---|---|
| `pcs <name>` / `pcs --profile <name>` | 启动位于 `$PCS_HOME/profiles/<name>` 的指定 profile。 |
| `pcs --profile <name> --from-default-profile <template>` | 用随附模板的全新副本替换自定义 profile，然后启动它。 |
| `pcs --profile acp` | 通过 ACP stdio 为自动化客户端提供服务，直至断开连接。 |
| `pcs --profile headless "job"` | 运行一个全新的持久化会话，打印最终答案并退出。 |
| `pcs --profile sdk` | 通过 JSON-RPC stdio 为 SDK 客户端提供服务，直至关闭或断开连接。 |
| `pcs --profile sdk-minimal` | 以独立极简 agent（智能体）配置树为 SDK 客户端提供服务。 |
| `pcs web` | 启动 Web profile。 |
| `pcs plugin --profile <name> <pnpm args>` | 通过在 profile 目录中转发给 pnpm 来管理该 profile 的插件。 |

运行命令时所在的目录将作为默认 workspace 根目录。`web`、`headless`、`sdk`、`sdk-minimal` 和 `acp` profile 在首次使用时会从随附模板自动初始化。使用 `--from-default-profile` 可以基于这些模板之一，在非内置名称处创建或重置其他 profile；通过 `pcs plugin` 则可以初始化一个以 base 为基础的 profile。`desktop` 名称保留给 Electron 持有的 profile，因此 CLI（命令行界面）会拒绝针对它的启动和配置 dump 请求。npm CLI 也会拒绝其插件管理请求；[Desktop 内置命令](../desktop/README.zh.md#bundled-command-runtime)可以使用该安装的运行时管理已初始化的 Desktop profile。

先关闭使用同一数据目录的全部 PCS 进程。运行 `pcs --data inspect`，然后用 `pcs --data backup <新目录>` 备份到 `PCS_HOME` 外。用 `pcs --data verify <快照>` 核对摘要，把原摘要单独保存。快照包含本地各代会话、工作区、项目记录、显式记忆及受支持的附件，也可能含有私密历史和已移除项目保留的日志。请像保护原件一样保护快照。工作文件单独保管。快照排除配置、凭据库和设置库。自定义存储路径需另行备份。建议分开保留已核验的升级前副本和最近一次可用备份，直至新版验证和恢复演练都完成。PCS 不会自动清理这些副本。

用同一版本运行 `pcs --data restore <快照> <新数据目录>`，选择当前数据目录和快照目录以外、尚不存在的位置。将 `PCS_HOME` 指向新目录，运行 `pcs web`。PCS 会拒绝在快照及其 `data` 子目录中启动。重新配置已授权的模型引用。核对项目路径、收件箱和最后一次保存结果后再允许新写入。恢复会沿用原工作目录路径。摘要仅能核对字节一致性，快照来源和新版兼容性需要另行确认。

关闭 PCS 后，用 `pcs --data diagnose <新文件>` 把诊断写到数据目录外。JSON 文件包含版本、平台、计数和固定的恢复建议，不含路径、名称、消息正文、凭据或文件摘要。非零退出表示检查未通过。恢复中断时请勿启动未完成的副本，另选新目录恢复已校验的备份。

`ready` 仅表示扫描完成。请查看 `projectHistory` 中的历史故障，其中包括已解决的故障。先在收件箱核实当前状态。结果不明的操作切勿重复执行。统计涵盖已记录的模型请求失败、测试失败和拒绝、Worker 工具请求被拒、计划拒批、运行超限和中断、待核对操作以及写入失败。缺少回执时无法断定操作是否执行。`no-project-data` 表示未找到支持的项目文档。

预演成功时，`storage` 汇总工作区、项目、审计、产物和记忆的数量。核对 `facts` 和 `excerpts` 是否一致。来源缺失或记录不兼容时停止预演，不输出记录内容。

用 `pcs --data shadow-summary <report>` 检查覆盖情况，`pcs --data shadow-template <report> <new-file>` 创建空表，`pcs --data shadow-compare <report> <sheet>` 进行[阈值核对](../../packages/workspace/memory/README.zh.md)。使用数据目录外的普通文件，每份不超过 64 KiB。这些操作不加载配置档。证据不足时退出码非零，不给出候选阈值。

`pcs --data preflight <snapshot>` 校验快照并读取项目记录和会话各代文件，源数据保持原状。默认按 Web 的存储配置核对，不读取个人配置。未压缩来源需指定 `--session-compression none`，并在恢复副本上使用 `pcs web --patch examples/session-jsonl.yml`。编码、主会话目录不匹配或记录不可读时停止升级。Windows Web 包的备份还会注明构建清单。恢复时使用同一构建。

扫描读取 v1 项目 JSON 单文件或逐条存储中的诊断字段。每份文档的诊断上限是 16 MiB。混用两种布局、版本不兼容、诊断字段损坏或文档超限时，扫描停止且不保留部分计数。流式备份独立运行。请保持原目录关闭，在匹配的版本中核查副本。

在 Windows Web 包中运行 `pcs --data check-install`，将清单摘要与单独留存的值比较。每次自检重新读取安装文件，核对声明的启动入口和必备恢复材料，用已校验的内容解析依赖和通告记录。补充通告要注明来源，所属包的路径、文件摘要和复核状态必须一致。用 `pcs --data example <new-directory>` 创建本机练习，用 `pcs --data check-example <directory>` 核对两份 CSV 输入。核对过程不会执行项目代码。

## 应用参数

启动器只解析自身的 flag，并将其后的所有内容交给已启动的 profile；注入该 profile 的任意应用插件都可以解析这份共享的不可变快照（[`dsh-cmdline`](../../packages/boot/cmdline/README.zh.md)）。启动器无法识别的第一个 token 标志着应用参数的开始：

```sh
pcs --profile web --port 8080       # --port belongs to the web app
pcs --profile tui --resume <id>     # example, assuming the tui profile is installed; --resume belongs to the terminal app
pcs --profile headless "run the tests"
pcs --profile web --help            # the web app's flags, not the launcher's
pcs --help                          # the launcher's own help
```

<a id="profiles"></a>
## Profile

profile 目录包含一个 `package.json`，其中记录树外插件依赖，以及 profile manifest（元数据清单）`dsh.profile`、其中按顺序排列的 `bundles` 列表；还包含一个 `cordis.patch.yml`，其中保存用户自己的 patch 层。在 YAML 中启用的 `dsh-hmr` 监视 profile manifest、profile 与 home 级 patch 文件，再通过统一串行重载重新组合所有层。未启用 HMR 时，更改在重启后生效。监听器注册期间发生的编辑与后续编辑使用相同的非致命重载错误报告。[插件管理器](../../packages/boot/plugin-manager/README.zh.md) 与 `pcs plugin` 共享包操作和 profile 写锁；更新依赖会保留已停用的组合包选择。CLI 包操作继承认证环境和终端描述符，支持交互式构建批准；service 调用保留清理后的环境并捕获诊断。

安装和 profile 启动会按声明的 `engines.dsh` 范围（未声明时按 DSH peer 范围），检查与 `pcs --version` 显示值相同的运行时版本。不兼容插件需要用户明确确认精确版本豁免。[插件管理器的兼容性参考](../../packages/boot/plugin-manager/README.zh.md#version-compatibility-and-exemptions)说明 `version-exemptions`、`allow-version`、`revoke-version`、持久化规则与风险。

配置树以空根为起点，依次叠加以下配置层：
- `dsh.profile.bundles` 中各组合包的 patch
- profile 自身的 `cordis.patch.yml`，然后是 home 级的 `$PCS_HOME/cordis.patch.yml`
- `--patch` 指定的覆盖层

`dsh.profile.bundles` 中列出的组合包先从 PCS 安装目录解析（`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-headless`、`@deepseek-ai/dsh-sdk-app`、`@deepseek-ai/dsh-sdk-minimal`、`@deepseek-ai/dsh-acp-app`），再从 profile 自身的 `node_modules` 解析；pnpm 会将树外插件安装到该目录。

使用 `--dump-default-config` 和 `--dump-config` 可在不启动的情况下检查组合后的配置树。`--dump-config-schema` 会导入组合树中插件声明的 schema，并打印描述 entry 与 patch 的 JSON Schema，而不是配置值；检查不受信任的插件前，请阅读 [schema dump 的安全性与范围](reference/README.zh.md#config-schema-dump)。

层的确切优先级、flag、关闭行为、部署默认值和源码执行方式，以 [CLI 行为参考](reference/README.zh.md)为准。[启动与重载失败表](../../packages/boot/app-boot/README.zh.md#startup-and-reload-failures)对比 optional、required 插件启动失败与配置 HMR 的行为。

## 可选覆盖层

`config/examples/` 交付 GitHub 评审 webhook、记忆 MCP 服务器与运行时 Cordis 工具的可选覆盖层。它们绝不属于默认 profile；设置与安全说明由[用户指南](../../docs/user/guide/index.zh.md)和[开发实战指南](../../docs/user/develop/practice/index.zh.md)负责。

## 开发

ACP 配置测试直接使用[共享补丁](../../snapshots/acp/escalation-approved/cordis.yml)，无需 Windows 检出支持符号链接。配置检查按 CLI 的测试依赖核对补丁中的插件。

生产运行需要已构建的包与前端产物。请在仓库根目录单独运行 `pnpm run build`，然后使用 `pnpm pcs <args...>` 运行 TypeScript 入口并转发所有参数；模块解析约定以[源码执行参考](reference/README.zh.md#source-execution)为准。

`@deepseek-ai/dsh/profile-boot` 导出向 Desktop Host 提供共享 profile 生命周期。已解析的应用 profile 为运行时包解析指定自己的安装锚点，同时沿用 Harness home patch、代理环境、遥测开关、patch 热重载和有界关闭。

打包安装通过同一个 `runCli()` 入口传入包管理器可执行文件。Desktop 载体还会启用其已初始化 profile 的插件操作；npm 启动不传入这些选项。安装包提供的包管理环境仅用于插件包操作；调用目录、普通 profile 选择与 agent shell 的 PATH 保留 CLI 语义。

[Web 失败矩阵](tests/profiles/web/tests/web-failure-matrix.expected.e2e.ts)在 `test:expected` 中通过构建后的 CLI 验证启动失败与启用 `awaitWriteFinish` 的原生配置 HMR。它不调用模型 API，而是检查经过认证的 HTTP 响应、诊断、恢复、进程退出与 dispose；[启动验收测试](tests/profiles/web/tests/web-best-effort-startup.expected.e2e.ts)还覆盖随附 Web 的必需依赖与端口冲突。
