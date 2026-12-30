# Cookbook：可演进性演练（X-001）

[English](evolvability-drill.md) | 中文

运行离线 X-001 演练，验证工具、沙箱与记忆 provider 可通过公开 seam 替换，模型 provider 脚本仅通过配置即可替换，旧版项目与记忆数据可以回读、升级和回退，并验证项目导出格式被接受或被明确拒绝。演练不访问网络、API 密钥或 PCS-stage1 证据仓库；它在私有操作系统临时目录中运行并写出一份 JSON 报告。

## 运行

```sh
pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z
pnpm exec vitest run scripts/x-001-evolvability-drill.spec.ts
```

任一检查失败时，脚本会在写出报告后以非零状态退出并抛错；`--at` 固定 `generatedAt` 以便逐字节重跑；`--out` 覆盖默认报告路径。报告包含每条断言一个布尔值的 `checks`、全部演练小节以及 `uncoveredSeams`。

## 各演练证明什么

**模型 provider 脚本替换。** 演练配置一个路由和模型，从 `scripts/drill/providers/alpha.ts` 导入配置的 `modelProvider.script`，通过真实 `@deepseek-ai/dsh-llm` 运行时运行一次请求，然后仅把该脚本字段改为 `scripts/drill/providers/beta.ts` 并再次运行相同请求。响应 `alpha-script-response` 与 `beta-script-response` 证明适配器已替换且未修改 LLM 运行时；报告记录替换前后运行时源码的 SHA-256。

**工具 provider 替换。** 演练把 `scripts/drill/providers/tool-alpha.ts` 作为 Cordis 插件挂载到未改动的 `@deepseek-ai/dsh-tools` 注册表，通过 `ctx.tools.schemas()` 与系统提示组装读取目录，执行共享的 `drill_echo` 工具，并通过 `tools/pre-execute` 权限路径拒绝一次调用。随后卸载 alpha 插件，在同一 seam 挂载 `scripts/drill/providers/tool-beta.ts`，重复目录、执行与拒绝检查。报告记录工具列表（`drill_alpha_only`/`drill_echo` 与 `drill_beta_only`/`drill_echo`）、`alpha:one` 与 `beta:one` 响应、拒绝消息，以及替换前后工具注册表源码的 SHA-256。

**沙箱 provider 替换。** 演练加载配置了确定性 `runnerCommand` 的真实 `LocalSandboxProvider`，并单独加载 `scripts/drill/providers/sandbox-beta.ts` 中的替换 `SandboxProvider` 实现。两个 provider 都挂载在未改动的 `SandboxPwshExecutor` 消费者下，限制真实 pwsh 命令；子进程打印 runner 传入的 provider 标记。消费者报告 `workspace-write`、本地 provider 为 `full` 强制、替换 provider 为 `partial`，证明 provider 声明了自己的强制事实。报告记录两侧响应以及沙箱服务与消费者源码的替换前后 SHA-256。

**记忆后端替换。** 演练在 JSON 存储后端通过真实 `@deepseek-ai/dsh-memory` 服务写入十三条事实，固定其中一条并测量 Recall@8；随后用 `exportFacts` 导出，启动全新的 SQLite 后端，按导出的摘要、原文、类型与固定状态重新写入，核对导出与重建条数并再次测量 Recall@8。报告记录两侧分数与 5 个百分点的掉点门槛；使用默认配置的主机同时验证自动注入保持关闭且 `context()` 为空。记忆服务源码的 SHA-256 保持不变。

**项目与记忆数据升级和回退。** 演练用旧形态记录预置 JSON 存储：不含后来归档与固定集合的 workspace 全局状态、不含本地包装或操作账本的裸 v1 项目记录，以及只含最初必填字段的记忆事实。随后启动真实 storage、domain、workspace 与 memory 服务，读取这三类记录，并执行一次带审计的项目写入与一条新记忆事实。关闭后验证升级文件，从自有备份恢复升级前副本，再次启动，并验证原始审计条数、事实条数与 workspace 记录均已恢复。报告给出回读布尔值、升级后计数与恢复后计数。

**导出兼容性。** 演练导出当前 v1 项目元数据归档并导入新 workspace，导入省略后续数组的最小旧版 v1 元数据归档，导出 `pcs.project-history` v1 文件并解码、导入另一个新 workspace，核对导入审计条目。随后构造其余字段有效但 `version: 2`（并重算内容摘要）的信封以及旧格式名，预期两者都以 `ProjectCommandError`（`PROJECT_COMMAND_REJECTED`，原因 `invalid-history`）拒绝，且被拒目标保持为空。报告记录接受的版本、导入审计条数、拒绝原因与消息以及目标状态检查。

## 升级与回退流程

1. 修改 provider 或数据形态前，先补充或更新 seam 契约及其自动化测试。
2. 升级前快照持久文件或数据库；快照保存在实时根目录之外。
3. 针对当前源码构建运行本演练及该 seam 自身测试。
4. 在开关后应用配置或 provider 变更；先观察，再设为默认。
5. 验证升级回读，并把报告随变更保存。
6. 回退时关闭开关、停止进程、用快照覆盖实时根目录，然后重新运行旧数据回读检查。不要原地混合新旧代数据。

## 明确不做

本演练覆盖工具、沙箱、模型与记忆 provider 替换，旧版项目与记忆数据升级及回退，以及 v1 导出接受与未知版本、旧格式名的明确拒绝。报告中的 `uncoveredSeams` 与[可演进性设计](../../.ome/design/extensibility.md)列出剩余缺口：协作策略注册（产品尚无 strategy provider seam）、新 MCP server 演练（本演练未接入离线 MCP 传输夹具）、远程控制配对与审计（尚无已鉴权配对 Host 服务作为产品 seam）、录制会话回放与 pass^k A/B 对比（快照框架是独立的 vitest 配置，确定性回放不构成真实 pass^k 证据），以及已发布代的 schema 版本升级迁移（已覆盖旧 v1 回读，但尚无已发布代或 schema 升级可迁移）。
