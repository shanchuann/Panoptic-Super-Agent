# C-002c 工作台对话与审批收尾

工作台默认打开团队群聊，显示已送达消息的发送者、收件人与时间。Lead 对话和任务记录各有入口。成员会话与审批在工作台内打开；窄屏通过成员按钮展开名单。底部沿用项目主会话输入框和现有成员寻址；权限范围由 Host 决定。

审批提交中、提交完成与请求不可操作显示不同反馈。项目成员单次审批通过后，浏览器回放验证了 Host 账本和实际写入。后续请求单独等待决定。项目默认配置继续关闭工作台。

PR #134 的评审回归覆盖从成员历史直接选择 Lead 和任务标签，以及名为 `project-owner` 的成员和项目所有者的消息归属。工作台内嵌记录隐藏分支按钮。

## 验收

| 命令或入口 | 结果 |
|---|---|
| `pnpm run build` | 10 项通过 |
| `pnpm exec vitest run --maxWorkers=2 packages/client/ui-workspace packages/client/ui-approval packages/experimental/client-ui-agent-team` | 21 个文件、600 项通过 |
| `DSH_SNAPSHOT=replay pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts` | 6 项通过。覆盖成员创建、送达记录、审批、重启恢复、进程停止和 390 像素布局 |
| `pnpm run verify-client-ui-i18n` | 1,230 个客户端源文件通过 |
| Windows 本机 `pcs-workbench-preview` | 隔离配置 HTTP 200，能打开群聊和 Lead 标签页，零模型请求，退出后端口释放 |

M5 价值评测沿用[预注册](../C-002a/M5-preregistration.md)，正式试验仍为 0/18。界面及执行链路验收不计入 M5。
