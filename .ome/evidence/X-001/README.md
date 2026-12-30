# X-001 可演进性契约与升级演练证据（E04）

工作树：`C:\PCS-build\PCS-rc01`，分支 `codex/phase2-development`；E04 实现 O-001 项目可观测性与 X-001 可复跑演练，并已提交本地 Git。未修改 PCS-stage1。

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
| `pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z` | exit 0；`ok: true`，21 项检查全部为 true（原 12 项保留于旧日志） | [`scripts/evidence/x-001-report.json`](../../../scripts/evidence/x-001-report.json) |
| `pnpm exec vitest run packages/telemetry/otel/tests packages/workspace/project-observability/tests packages/workspace/workspace/tests/project-audit.spec.ts packages/workspace/workspace/tests/workspace.spec.ts scripts/x-001-evolvability-drill.spec.ts` | 7 文件 / 238 测试通过（7.71s） | [`scripts/evidence/e04-focused-tests.log`](../../../scripts/evidence/e04-focused-tests.log) |
| `pnpm run typecheck` | 5 通过 / 0 失败（97.11s） | [`scripts/evidence/e04-typecheck.log`](../../../scripts/evidence/e04-typecheck.log) |
| `pnpm run build` | 10 通过 / 0 失败（143.01s） | [`scripts/evidence/e04-build.log`](../../../scripts/evidence/e04-build.log) |
| 定向 lint（本次新增与修改的 22 个文件） | 0 warning / 0 error（6.3s） | [`scripts/evidence/e04-lint.log`](../../../scripts/evidence/e04-lint.log) |

## 演练覆盖

- **模型 provider 脚本替换**：仅改变配置字段 `modelProvider.script`（`scripts/drill/providers/alpha.ts` → `beta.ts`），在真实 `@deepseek-ai/dsh-llm` 运行时注册同一路由与模型；响应由 `alpha-script-response` 变为 `beta-script-response`，LLM 运行时源码 SHA-256 前后一致。
- **项目/记忆旧数据升级与回退**：预置裸 v1 项目记录（无本地包装、无操作账本）、仅必需字段的记忆事实、缺少归档/固定字段的 workspace 全局状态；真实服务回读后执行一次审计写入与一条新记忆，验证持久文件升级；随后从备份恢复旧文件并重启，审计条数恢复为 0、记忆事实恢复为 1、workspace 记录一致。

## 未覆盖 seam（报告 `uncoveredSeams` 同步列出）

最终剩余：coordination strategy 注册、新 MCP server 离线演练、远程控制配对与审计、录制会话回放与 pass^k A/B、已发布代 schema 升级迁移。原九项清单中 tool/sandbox provider、记忆后端替换与 Recall 对比、旧导出包接受/拒绝已由下方扩展记录覆盖。详述见 [可演进性设计](../../design/extensibility.md#8-x-001-演练落地)。

## 扩展记录：seam 契约与导出兼容（2026-12-30，task-7）

- 基线：分支 `codex/phase2-development`；本次改动已本地提交，未修改 PCS-stage1、未运行真实 CLI/模型或使用凭据。
- 新增文件：`scripts/x-001-seam-drills.ts`、`scripts/drill/providers/tool-alpha.ts`、`scripts/drill/providers/tool-beta.ts`、`scripts/drill/providers/sandbox-beta.ts`、`scripts/drill/providers/sandbox-runner.mjs`；修改文件：`scripts/x-001-evolvability-drill.ts`、`scripts/x-001-evolvability-drill.spec.ts`、`docs/cookbook/evolvability-drill.md`、`docs/cookbook/evolvability-drill.zh.md`、`docs/cookbook/evolvability-drill.i18n.yaml`、`.ome/design/extensibility.md`、`scripts/evidence/x-001-report.json`、`.ome/evidence/X-001/report.json`、本 README。
- 当前 `report.json` 含 21 项 `checks`（全部为 true）与 5 项 `uncoveredSeams`；原“演练覆盖/未覆盖 seam”清单由本节更新。
- **工具 provider 替换**：两个 Cordis 插件 `tool-alpha.ts` / `tool-beta.ts` 先后挂载到未改动的 `@deepseek-ai/dsh-tools` 注册表，覆盖 `ctx.tools.schemas()`/系统提示目录、`ctx.tools.execute` 共享 `drill_echo` 执行（`alpha:one` → `beta:one`）和 `tools/pre-execute` 拒绝路径（`drill permission denied`），工具注册表源码 SHA-256 前后一致。
- **沙箱 provider 替换**：真实 `LocalSandboxProvider`（配置确定性 `runnerCommand`）与替换 `SandboxProvider`（`sandbox-beta.ts`）分别挂载在未改动的 `SandboxPwshExecutor` 消费者下，通过真实 pwsh 子进程执行并回传 `sandbox:alpha` / `sandbox:beta`；消费者报告 `workspace-write`、`full` / `partial` enforcement、`denied: false`，沙箱服务与消费者源码 SHA-256 前后一致。
- **记忆后端替换**：同一批 13 条事实在 JSON 后端写入并固定 1 条，经 `exportFacts` 导出后在 SQLite 后端重建（13 条、固定状态往返一致）；Recall@8 为 1.0000 → 1.0000（掉点 0pp，门槛 ≤5pp）；默认配置主机 `injectionEnabled=false` 且 `context()` 为空；内存服务源码 SHA-256 前后一致。
- **旧导出包接受与明确拒绝**：当前 v1 元数据归档与省略后续数组的最小旧版 v1 归档均导入成功；`pcs.project-history` v1 导出、解码并导入成功（导入审计 1 条）；`version: 2` 信封（重算内容摘要）与 `pcs.project-history-v0` 格式均以 `ProjectCommandError`（`PROJECT_COMMAND_REJECTED`，原因 `invalid-history`）拒绝，被拒目标保持为空。
- **仍未覆盖**：coordination strategy（无 strategy provider/mode registry seam）、新 MCP server 演练（无离线 MCP 传输夹具）、远程控制配对与审计（无已鉴权配对 Host 服务 seam）、录制会话回放与 pass^k A/B（快照为独立 vitest 配置，无可重复 pass^k/A/B runner，确定性回放不伪造 pass^k 证据）、已发布代 schema 版本升级迁移（仅覆盖旧 v1 回读）。

### 本次复跑命令与结果

| 命令 | 结果 |
|---|---|
| `pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z` | exit 0；`ok: true`，21 项检查全部为 true；报告同步复制到 `.ome/evidence/X-001/report.json` |
| `pnpm exec vitest run scripts/x-001-evolvability-drill.spec.ts` | 1 文件 / 1 测试通过（约 2s） |
| `pnpm run typecheck` | 5 通过 / 0 失败（25.60s） |
| 定向 oxlint（7 个新增/修改脚本与夹具） | 0 warning / 0 error（3.6s） |
| `pnpm run verify-md-wrap` / `pnpm run verify-translation-pairing` | 2306 文件通过 / 1127 对文档一致 |
| `pnpm run verify-md-links` | 失败于既有无关链接：`docs/adr/ADR-0004-model-gateway.md(.zh).md:40` 指向缺失的 `.ome/evidence/G-001/acceptance.md`（非本次改动） |
