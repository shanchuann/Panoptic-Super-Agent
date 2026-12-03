# P-003 本机执行与恢复验收

验收日期为 2026-12-03。开发分支 `codex/p1-run-ledger-recovery` 以 PR #101 的分支为基线。提交顺序见[提交清单](commits.json)。测试通过 Web Host 的真实 Agent、工具和存储组合运行，模型返回由脚本提供。

## 故障注入

| 注入点 | 原账本 | 重开后的期望 | 实测 |
|---|---|---|---|
| 工具进入执行前 | pending | failed，标记未派发 | 重开后无标记文件。重新获得单次审批后才执行一遍 |
| 实际效果发生后，账本未提交 | executing | unknown，等待获批核对 | 标记只有一行。再次请求执行仍只有一行。获批后进入 reviewed |
| 成功回执已经持久化 | committed | committed，保留原结果引用 | 结果值为 1，引用指向工具返回。标记只有一行，重开仍只有一行 |

## 回合收口

| 回合结果 | Run | Task | 依据 |
|---|---|---|---|
| 普通结束 | paused | waiting_input | 同一任务下次 start 继续原 Run |
| 已完成验证 | succeeded | done | 成功的检查结果有会话证据 |
| 用户取消 | cancelled | cancelled | 运行中的 PowerShell 测试进程消失，预定输出文件未产生 |
| Host 关闭 | 关闭时保留活动状态 | 关闭时保留活动状态 | 重开主会话后 Run 记为 interrupted，任务记为 failed |
| 模型或最后一次副作用失败 | failed | failed | 失败或已解除阻塞的任务先 retry 再 start |

## 恢复与产物

首个恢复请求检查 `Project recovery. Inspect unresolved effects before retrying.`。未确认副作用给出 `inspect-and-review`，正常暂停给出 `resume-task`。获批核对会把原结论加入下一次请求。实测引用与持久账本和图谱对应。

已派发场景的下一次请求包含人工确认的原文 `The fixture file has one marker. The original tool outcome remains uncertain.`，图谱有与同一操作关联的核对结论和审批 ID。

文件首次登记后按路径记录哈希和字节数。同内容沿用当前版本，内容改变产生第二版本。图谱和项目导出都包含两版。项目存储为 v1 单文件，检查点保存引用，兼容仍使用旧状态值的记录。

## 写入测量

Windows 上用同一个合成项目运行两轮。订阅 `domain/changed` 统计后端确认的项目域写入，回合收口后读 `project.json` 的文件字节数。首轮保存任务、账本和初版产物，共 15 次、12,720 字节。第二轮包括继续、修改产物和验证，共 16 次、19,991 字节。次数包含该轮全部项目状态写入。服务测试重复提交同一检查点，第二次增加 0 次写入。

## 执行命令

| 本地命令 | 实测 |
|---|---|
| `pnpm install --frozen-lockfile` | 安装成功，沿用最终锁文件 |
| `pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts packages/api/workspace-controller/tests --maxWorkers 1` | 原基线 184 项通过。增量后共 193 项通过 |
| `DSH_SNAPSHOT=replay pnpm run test:web:built apps/web/tests/project-conversation.e2e.ts --maxWorkers 1` | 10 项通过，包括原有 5 项及新增 5 项 |
| 同一 Web 命令加 `-t 'before dispatch'` | 增加失败任务直接 start 被拒绝和 retry 后可进入新 Run 的断言，选中 1 项通过 |
| `pnpm run build:artifacts`，随后 `pnpm run build:check` | 分别通过 8 项和 2 项 |
| `pnpm run verify-translation-pairing packages/workspace/workspace/README.md packages/api/session-controller/README.md packages/api/workspace-controller/README.md` | 3 组通过 |
| `pnpm run test:docs` 与 `pnpm run doc-sync` | 文档全仓检查存在基线问题，包括已移除工作流的链接、ADR 双语缺失和旧提交引用 |

新增服务用例在对应入口实现前曾给出缺少 Run 收口、账本派发、人审和产物登记的失败。Web 故障注入让工具链在确定位置中断，再关闭并重建同一测试 Host。PowerShell 取消检查真实子进程，而非用桩替代子进程。旧 v1 夹具继续可读，SessionHeader、事件 JSONL 与 SESSION_FORMAT_VERSION 无变更。

回退代码前先关闭 Host 并备份项目域文件。旧程序可能无法读取包含新增账本状态的 project v1 文件，可用升级前的副本恢复。回退代码不会撤销已经发生的文件写入。
