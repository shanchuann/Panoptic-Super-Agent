# X-001 可演进性契约与升级演练证据（E04）

工作树：`C:\PCS-build\PCS-rc01`，分支 `codex/phase2-development`，基线 `cc09e5b5`；未提交 git、未修改 PCS-stage1。E04 实现 O-001 项目可观测性与 X-001 可复跑演练。

## 产物

- 可复跑演练脚本：[`scripts/x-001-evolvability-drill.ts`](../../../scripts/x-001-evolvability-drill.ts)
- 演练自动化测试：[`scripts/x-001-evolvability-drill.spec.ts`](../../../scripts/x-001-evolvability-drill.spec.ts)
- JSON 报告：[report.json](report.json)（同时写入 [`scripts/evidence/x-001-report.json`](../../../scripts/evidence/x-001-report.json)）
- 演练文档：[cookbook/evolvability-drill.md](../../../docs/cookbook/evolvability-drill.md) / [中文](../../../docs/cookbook/evolvability-drill.zh.md)
- 项目可观测性包：[`packages/workspace/project-observability`](../../../packages/workspace/project-observability/README.md)
- OTel trace 通道：[`packages/telemetry/otel/src/trace.ts`](../../../packages/telemetry/otel/src/trace.ts)

## 复跑命令与结果（2026-12-30）

| 命令 | 结果 | 日志 |
|---|---|---|
| `pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z` | exit 0；`ok: true`，12 项检查全部为 true | [`scripts/evidence/e04-drill.log`](../../../scripts/evidence/e04-drill.log) |
| `pnpm exec vitest run packages/telemetry/otel/tests packages/workspace/project-observability/tests packages/workspace/workspace/tests/project-audit.spec.ts packages/workspace/workspace/tests/workspace.spec.ts scripts/x-001-evolvability-drill.spec.ts` | 7 文件 / 238 测试通过（7.71s） | [`scripts/evidence/e04-focused-tests.log`](../../../scripts/evidence/e04-focused-tests.log) |
| `pnpm run typecheck` | 5 通过 / 0 失败（97.11s） | [`scripts/evidence/e04-typecheck.log`](../../../scripts/evidence/e04-typecheck.log) |
| `pnpm run build` | 10 通过 / 0 失败（143.01s） | [`scripts/evidence/e04-build.log`](../../../scripts/evidence/e04-build.log) |
| 定向 lint（本次新增与修改的 22 个文件） | 0 warning / 0 error（6.3s） | [`scripts/evidence/e04-lint.log`](../../../scripts/evidence/e04-lint.log) |

## 演练覆盖

- **模型 provider 脚本替换**：仅改变配置字段 `modelProvider.script`（`scripts/drill/providers/alpha.ts` → `beta.ts`），在真实 `@deepseek-ai/dsh-llm` 运行时注册同一路由与模型；响应由 `alpha-script-response` 变为 `beta-script-response`，LLM 运行时源码 SHA-256 前后一致。
- **项目/记忆旧数据升级与回退**：预置裸 v1 项目记录（无本地包装、无操作账本）、仅必需字段的记忆事实、缺少归档/固定字段的 workspace 全局状态；真实服务回读后执行一次审计写入与一条新记忆，验证持久文件升级；随后从备份恢复旧文件并重启，审计条数恢复为 0、记忆事实恢复为 1、workspace 记录一致。

## 未覆盖 seam（报告 `uncoveredSeams` 同步列出）

tool provider 替换、sandbox provider 替换、记忆后端替换与 Recall 对比、coordination strategy 注册、新工具/MCP server 注册、远程控制配对与审计、录制会话回放与 pass^k A/B、旧版导出包接受或明确拒绝、已发布代的 schema 版本升级迁移。详述见 [可演进性设计](../../design/extensibility.md#8-x-001-演练落地)。
