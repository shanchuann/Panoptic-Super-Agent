# P-005 评审复验

[PR #114](https://github.com/shanchuann/Panoptic-Super-Agent/pull/114) 初审指出两处执行边界问题。修复均使用 Session Controller 的现有生命周期扩展点。

| 场景 | 修复前 | 修复后 | 测试 |
|---|---|---|---|
| 超限时有普通排队和转向消息 | 取消会清空待发送队列，已被模型步骤取出的转向消息也会丢失 | 保留待发送队列，按原顺序把被拦截步骤取出的用户消息放回下一轮队列 | `preserves accepted queue and steering input when a model step reaches the limit` |
| 工具审批等待超过 Run 时限 | 审批前通过时长检查后，工具可能在截止时间后执行 | 工具调度入口再次检查时长，记录 `duration-limit` 并返回未执行结果 | `stops an approved tool before dispatch when approval outlasts the run deadline` |

第二项无密钥测试把时限设为 5 秒，审批夹具在实际截止点后返回批准。断言工具体没有调用、项目账本没有登记该操作，Run 与任务保留超限终态。Workspace 的单位边界继续用注入时钟测到限和超限。前一项断言两条已获 Host 接收的消息仍待发送，保留原内容。

| 复验 | 结果 |
|---|---|
| `pnpm exec vitest run packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/workspace/workspace/tests/workspace.spec.ts --maxWorkers 1` | 132 项通过 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-conversation.e2e.ts -t 'stops a project at its step limit\|preserves accepted queue\|before dispatch when approval\|cancels the Run and its PowerShell child' --maxWorkers 1` | 6 项通过，覆盖上限、消息保留、过期审批和三种既有取消场景，48.25 秒 |
| `pnpm run build` | 10 个门禁通过。随后重建 Session Controller 产物并复跑上列 Web 测试 |
| `pnpm run build:check` | 最新产物的 2 个门禁通过，21.17 秒 |
