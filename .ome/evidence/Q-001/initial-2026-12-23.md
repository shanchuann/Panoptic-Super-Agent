# Q-001 Standard 自动代码评审

2026-12-23 从 A-001/U-005 已合入的 `main` 开始，分支为 `codex/q001-standard`。

## 已实现

- 项目域持久化 `reviews`，不改 Session JSONL 和 `SESSION_FORMAT_VERSION`。
- 记录任务、Run、冻结基线、diff hash、文件列表、轮次、Standard 规则版本、Reviewer/Verifier、候选、发现、耗时和 token 用量。
- Worker 和主会话 Run 在收口前触发 Standard 评审。纯只读 Run 没有 `workspace/changes` 文件变更时不调用评审模型。
- `workspace-changes` 保持普通 subagent 默认排除，只允许 Router 显式追踪当前 Worker Session，避免扩大其他 subagent 的记录范围。
- Find 使用五个只读 lens 并行运行。Verify 为每个候选启动独立只读验证者。Reviewer 和 Verifier 没有工具、写入、命令、成员或审批能力。
- Rank 合并同文件、行号和根因标题的重复发现，并按严重度排序。被 Verify 判为 rejected 的候选不进入最终 findings。只有 introduced 且 confirmed 的 blocker/major 阻断。任何不确定发现或评审基础设施失败都阻断并写入项目域。
- `automaticCodeReview` 配置默认开启。关闭时不产生额外评审模型调用。
- 任务图和 BeUI 任务详情显示最新评审 verdict、轮次、快照 hash、Reviewer/Verifier 数量、用量和逐条发现。所有文案进入中英文 locale。

## 验证结果

```text
pnpm exec vitest run packages/workspace/workspace/tests/workspace.spec.ts --testTimeout=30000
157 passed

pnpm exec vitest run packages/api/session-controller/tests/router.host.spec.ts
6 passed

pnpm exec vitest run packages/client/ui-workspace/tests/project-board.client.spec.tsx
13 passed

pnpm exec vitest run packages/deliverables/workspace-changes/tests/plugin.spec.ts -t "tracked delegated|ignores subagent"
2 passed

pnpm exec vitest run packages/deliverables/workspace-changes/tests/plugin.spec.ts --testTimeout=30000
18 passed

pnpm exec vitest run packages/api/session-controller/tests/project-run-guard.host.spec.ts packages/client/ui-workspace/tests/project-board.client.spec.tsx --testTimeout=30000
24 passed

pnpm run typecheck
5/5 gates passed

pnpm run build:artifacts
8/8 gates passed

pnpm run build:check
2/2 gates passed
```

## 真实 provider 评测状态

已尝试使用 `pnpm dsh --profile headless` 运行非 M5 合成评审探针。当前进程未提供 `DEEPSEEK_API_KEY`，命令以 `MISSING_CREDENTIAL` 退出，未产生模型结果。记录见 `real-provider-attempt-2026-12-23.txt`。

## 已知缺口

- 本轮尚未调用真实 provider 完成 Q-001 合成缺陷、误报过滤、重复发现和干净改动评测。固定脚本样本不能替代真实模型准确率。
- 当前真实 provider 评测仍未完成。缺少凭据时系统保持阻塞，不伪造评测结果。
- 当前只实现 Standard。Quick、Deep、按需评审、评审规则管理和外部 GitHub/CI 集成保持后置。
