# 本机智能体单次授权评审与恢复

2026-12-18 在 Windows 上验证。工作区所有者可从协作工作台为一项任务指定两位空闲的本机 CLI 智能体，在主输入框提交。起草方可以直接答复，也可以向指定评审者发送一次草稿。评审者使用独立会话，只有匹配的回复才能恢复起草会话。手动转交定稿使用新的消息关联编号。

## 验证记录

- `pnpm run build` 首次因 supervise 缺少显式返回类型失败，补充类型后最终 10 项通过，0 项失败，0 项跳过。
- `pnpm exec vitest run --maxWorkers=2 packages/workspace/workspace/tests/peers.spec.ts packages/experimental/client-ui-agent-team/tests/addressing.client.spec.ts packages/api/workspace-controller/tests/workspace-controller.host.spec.ts packages/workspace/workspace/tests/workspace.spec.ts` 通过 174 项。覆盖所有者权限、伪造回复、重复评审、缺少会话、评审者离线、调用失败、转交定稿和恢复后不重放已中断任务。
- 设置 `DSH_SNAPSHOT=replay` 后执行 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts -t "authorized peer review|delivers a local peer"`。选中的 2 项通过，另 7 项未选。评审用例在临时 PCS_HOME 启动模拟 Codex 与 dsh 的两个独立 Node 进程，经 Web、Host 与 SQLite 验证 task、query、result、result 四条记录及最终答复。390 像素宽度下页面无横向溢出。
- `pnpm run verify-pcs-beui` 通过客户端词条检查及两项界面测试。`pnpm run verify-config-catalog` 通过三份产物检查。

## 适用范围

PCS 运行期间只对已注册、路径未变的 CLI 自动恢复一次。手动断开和 MCP 工具不触发自动恢复。任务内容及适配器输入输出保存在本机 SQLite 内，发送前确认双方可信。真实厂商 CLI 的登录状态、模型质量、跨进程写入授权与系统服务重启不在本次验证范围。未发起 M5 试验。
