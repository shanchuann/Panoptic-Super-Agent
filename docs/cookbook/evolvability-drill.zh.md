# Cookbook：可演进性演练（X-001）

[English](evolvability-drill.md) | 中文

运行离线 X-001 演练，验证仅通过配置即可替换模型 provider 脚本，并验证旧版项目与记忆数据可以回读、升级和回退。演练不访问网络、API 密钥或 PCS-stage1 证据仓库；它在私有操作系统临时目录中运行并写出一份 JSON 报告。

## 运行

```sh
pnpm exec tsx scripts/x-001-evolvability-drill.ts --out scripts/evidence/x-001-report.json --at 2026-12-30T00:00:00.000Z
pnpm exec vitest run scripts/x-001-evolvability-drill.spec.ts
```

任一检查失败时，脚本会在写出报告后以非零状态退出并抛错；`--at` 固定 `generatedAt` 以便逐字节重跑；`--out` 覆盖默认报告路径。报告包含每条断言一个布尔值的 `checks`、两个演练小节以及 `uncoveredSeams`。

## 两个演练各自证明什么

**模型 provider 脚本替换。** 演练配置一个路由和模型，从 `scripts/drill/providers/alpha.ts` 导入配置的 `modelProvider.script`，通过真实 `@deepseek-ai/dsh-llm` 运行时运行一次请求，然后仅把该脚本字段改为 `scripts/drill/providers/beta.ts` 并再次运行相同请求。响应 `alpha-script-response` 与 `beta-script-response` 证明适配器已替换且未修改 LLM 运行时；报告记录替换前后运行时源码的 SHA-256。

**项目与记忆数据升级和回退。** 演练用旧形态记录预置 JSON 存储：不含后来归档与固定集合的 workspace 全局状态、不含本地包装或操作账本的裸 v1 项目记录，以及只含最初必填字段的记忆事实。随后启动真实 storage、domain、workspace 与 memory 服务，读取这三类记录，并执行一次带审计的项目写入与一条新记忆事实。关闭后验证升级文件，从自有备份恢复升级前副本，再次启动，并验证原始审计条数、事实条数与 workspace 记录均已恢复。报告给出回读布尔值、升级后计数与恢复后计数。

## 升级与回退流程

1. 修改 provider 或数据形态前，先补充或更新 seam 契约及其自动化测试。
2. 升级前快照持久文件或数据库；快照保存在实时根目录之外。
3. 针对当前源码构建运行本演练及该 seam 自身测试。
4. 在开关后应用配置或 provider 变更；先观察，再设为默认。
5. 验证升级回读，并把报告随变更保存。
6. 回退时关闭开关、停止进程、用快照覆盖实时根目录，然后重新运行旧数据回读检查。不要原地混合新旧代数据。

## 明确不做

X-001 任务卡列出六个 seam 与五类演练。本次实现只覆盖模型 provider 脚本替换与项目/记忆旧数据升级及回退。报告中的 `uncoveredSeams` 与[可演进性设计](../../.ome/design/extensibility.md)列出剩余缺口：工具 provider、沙箱 provider、带召回对比的记忆后端替换、协作策略、新工具或 MCP server、远程控制配对、录制会话回放与 pass^k 对比、旧版导出包接受检查，以及已发布代的 schema 版本升级迁移。
