---
kind: upgrade-guide
description: "产品启动器、源码脚本与插件版本参数统一使用 PCS 名称。"
---

# 用 `pcs` 启动各个 profile

[English](guide.md) | 中文

## 变更

0.2.1-rc.3 之后的版本提供 `pcs` 命令及同名工作区脚本。调用旧版 `dsh` 命令或工作区脚本的地方需要改名。PCS 从 `PCS_HOME`（默认为 `~/.pcs`）读取 profile、设置和凭据，不会在启动时导入其他安装的数据。`@deepseek-ai/dsh` 包名、插件清单字段、SDK 运行时选项和会话格式继续有效。

## 迁移

1. 重新构建或安装 CLI。终端快捷方式、脚本和 ACP 客户端配置中的程序名改为 `pcs`。在源码目录执行 `pnpm pcs acp --help`，安装后执行 `pcs acp --help`。两者均显示 `Usage: pcs --profile acp`。
2. 保留原有 PCS 目录。需要自定义位置时，把 `PCS_HOME` 设为旧应用数据目录以外的独立路径。保留旧目录。运行 `pcs web`，核对已选服务商并重新打开保存过的项目任务。缺少服务商时在设置中配置，避免在命令中粘贴密钥。
3. 管理现有插件版本例外时，用 `--pcs-version` 指定确切的运行时版本。运行 `pcs plugin --profile web version-exemptions` 核对结果。解析时仍兼容旧参数。
4. 维护脚本改用 `pnpm run verify-pcs-package-licenses`、`pnpm run release:pcs` 和 `pcs-pack-vfs-image`。重新安装工作区依赖以刷新命令链接。
5. Python 运行时 wheel 同样安装 `pcs`。在单独的 Python 环境中使用，显式指定专用 `DSH_HOME`。使用 Node 版 PCS 时退出该环境。
6. 调用配置助手的代码须等待 `initializeProfileFromDefault(...)` 和 `prepareProfile(...)` 返回的 Promise。同一台机器上对同名配置的替换会串行进行。等待写入锁超时时，先检查其他初始化进程是否仍在运行，再重试。
