# 成员权限验收

## 浏览器回放

工作台打开后，从团队任务详情授权当前 Run 写入 `review.txt`。成员创建并更新文件，两次写入均无逐次审批。所有者勾选风险确认后为该成员启用 Full access。成员从空闲状态唤醒，写入工作区外的临时文件。所有者切回 Workspace write 后，同一成员再次写入该文件被拒绝，文件内容保持第一次写入的值。账本中的三次成功操作归属于同一成员、团队和 Run，审计包含所有者的确认和越界拒绝。

[成员权限截图](member-full-access.png)

| 验证命令 | 结果 |
|---|---|
| `pnpm run build` | 10 项通过，0 失败。 |
| `pnpm run build:check` | 修复浏览器夹具后，Host 和 Client 两项聚合检查通过。 |
| `pnpm exec vitest run packages/experimental/agent-team packages/workspace/workspace packages/client/ui-workspace packages/api/session-controller/tests/project-run-guard.host.spec.ts` | 24 个文件，761 条通过。 |
| `DSH_SNAPSHOT=replay` 下 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-workbench.e2e.ts` | 1 个文件，5 条通过。 |
| `DSH_SNAPSHOT=replay` 下 `pnpm exec vitest run --config vitest.web.config.ts --maxWorkers=1 apps/web/tests/project-board.e2e.ts apps/web/tests/project-inbox.e2e.ts apps/web/tests/project-conversation.e2e.ts` | 默认关闭回归，3 个文件，22 条通过。 |
| `pnpm run verify-client-ui-i18n` | 1,228 个源文件通过。 |
| `pnpm run verify-doc-budgets` | 7 篇文档通过。 |

权限回放首轮因同名任务按钮触发定位失败，随后暴露空闲成员已从运行时卸载时无法保存选择。修复后，定向回放又因 Lead 消耗了成员的脚本响应而没有生成目标文件。将两者的脚本按会话隔离后，整份工作台回放通过。

测试使用回放模型。M5 的模型实测、增益和放行结论另行记录。

## 评审复验

工作台把 `alias/.gitignore` 解析为 `notes/.gitignore` 并保存授权，拒绝解析到工作区外的文件。Host 拒绝给 Lead Run 创建成员文件授权。成员从活动会话卸载时，保存的权限在下一次唤醒时应用。为成员重新确认完全权限后，测试核对其持久化策略，关闭工作台并重启 Host，随后验证团队消息不能唤醒该成员。

- `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts packages/api/session-controller/tests/project-run-guard.host.spec.ts` 通过 2 个文件、142 条用例。
- `pnpm run build` 首轮因错误响应字段类型失败。改用现有错误字段后，最终构建通过 10 项检查。
- 权限回放先后暴露跨会话的等待竞争和成员卸载后的持久化竞争。按成员回合等待，并在更新权限时重新取得可写会话后，[完整回放](review-web.txt)通过 5 条用例。
- `pnpm run doc-sync` 通过 38 项，5 项失败。Cordis 目录已重新生成。其余检查涉及现有文档的失效链接、翻译配对、术语和仓库引用。
