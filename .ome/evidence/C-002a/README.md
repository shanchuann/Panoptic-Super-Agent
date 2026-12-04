# C-002a 容量实测

## 方法

- 一次性脚本 [capacity.ts](capacity.ts)，运行命令：`pnpm exec tsx .ome/evidence/C-002a/capacity.ts`。
- 夹具：16 成员（先 `provisioning` 再 `active`，共 32 个 `team/member` 事件）、16 个任务、200 条消息；每条消息写 `team/message/queued` 与 `team/message/delivered`，共 400 个事件。
- 三档：1KB 全文、64KB 全文、64KB 消息只存 512B 摘要。
- 测量：事件 JSONL 字节、投影状态与客户端视图字节、7 次折叠的中位耗时；对照 400 条 `team/task` 事件。
- 无模型调用、无密钥；Node v24.15.0 / win32。

## 结果

| 场景 | 200 条消息日志增量 | 每条 | 投影状态 | 客户端视图 | 折叠中位 |
|---|---:|---:|---:|---:|---:|
| 1KB 全文 | 285,672 B | 1,428 B | 238,043 B | 4,617 B | 2.45 ms |
| 64KB 全文 | 13,188,072 B | 65,940 B | 13,140,443 B | 4,617 B | 1.20 ms |
| 64KB 摘要 512B | 183,272 B | 916 B | 135,643 B | 4,617 B | 1.28 ms |

基线：16 成员 + 16 任务 = 48 个事件，12,236 B，折叠 2.30 ms。400 条 `team/task`：111,470 B，状态 5,009 B，折叠 2.30 ms。完整数据见 [capacity-report.json](capacity-report.json)。

## 结论

1. 客户端视图 4,617 B，不随消息量增长：200 条截断与“只发布 members/tasks”生效。
2. 折叠耗时 1.2–2.5 ms，远低于 100 ms，不慢于同等数量的 `team/task` 事件；回放不是瓶颈。
3. 1KB 全文 1,428 B/条，低于 4 KB 判据；200 条约 0.29 MB。
4. 64KB 全文 65,940 B/条，200 条约 13.2 MB；日志与检查点都无法接受。
5. 64KB 只存 512B 摘要 916 B/条，200 条约 0.18 MB，与 1KB 全文同量级。
6. 20% 导出增幅应按真实项目会话基线评估；本夹具基线只有 12 KB，百分比不具代表性。

## 决策建议

D3 改为：恢复写现有 `team/message` 事件；正文不超过 2 KB 写全文，超过 2 KB 只写不超过 500 字的摘要与消息引用（`messageId` + `targetId`，全文留在目标成员会话）。事件流仍可回放，日志与检查点保持在 4 KB/条以内，避免 64 KB 消息把会话日志放大到 13 MB 量级。

## 复现

```text
pnpm exec tsx .ome/evidence/C-002a/capacity.ts
```

脚本只构造 Session 事件包络并调用 `teamProjectionDefinition`，不启动 Host、不调用模型。
