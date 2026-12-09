# M5 启动前检查

2026-12-10，用户批准的 [M5 预注册方案](M5-preregistration.md)已推送到 `codex/workbench-m5-preregistration`。提交前变更范围核对与 Git 空白检查通过，推送前类型检查 5/5 通过。试验提示提交 0 次，暂无实测指标，阶段 2 未放行。

`pnpm run verify-cli-help` 单独重试通过，7 份 CLI 帮助页均为最新。`DSH_GATE_CONCURRENCY=2 pnpm run doc-sync` 中 CLI help 也通过（26.50 秒）。全门禁运行 371.43 秒，36 项通过、7 项失败、0 项跳过。七个失败类别与 [M4 复验](../C-002c/m4-doc-sync-final-acceptance.md) 一致。本分支的预注册及命令基线也包含固定提交标识，命中了 repository references 检查。原始输出保存在本地证据目录的 `doc-sync-2026-12-10.log`。

## 启动阻塞

- 本机桌面 profile 选择 OpenCode Go 的 `deepseek-v4.1-flash`，推理档位为 `high`。尚未确认两套隔离 Host 发出的模型请求使用相同路由和参数。只应保存服务端地址、模型、推理档位及相关生成参数，认证头和密钥不得进入证据。
- 固定基线下还需验证每次启动使用独立的工作树、Host 数据和会话。交付文件由 Lead 写入专用结果目录，需验证该目录可以在两组相同的 Workspace write 权限下使用。

## 实测前修订

用户明确取消独立的 token 额度保护。每轮保留 30 分钟停止条件，记录全部会话的服务端 token 用量。适配器在请求结束时报告用量；如取消或故障导致会话缺少记录，按预注册判失败并保留已取得的记录。
