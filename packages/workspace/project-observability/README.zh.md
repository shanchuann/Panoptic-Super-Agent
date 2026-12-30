---
description: "为项目、Run、工具、验证与项目审计活动导出默认关闭且脱敏的 OpenTelemetry span。"
kind: "package-reference"
---

# @deepseek-ai/dsh-project-observability

[English](README.md) | 中文

## 概述

启用本插件可导出 OTLP/JSON span，将同一项目的 Run、工具、验证与已提交审计条目串联起来。插件默认关闭：关闭时不构建 tracer、HTTP 传输或事件监听。启用后只发送不透明标识、状态、工具名和审计动作名；提示正文、工具参数、结果、错误消息与审计原因不会进入 span。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在同一组合中挂载 `@deepseek-ai/dsh-otel`、`@deepseek-ai/dsh-workspace` 与本包；插件注入 `ctx.otel` 和 `ctx.workspaceRegistry`。部署通过配置选择启用，因此默认产品组合不挂载它。加入如下 profile patch 行即可启用：

```yaml
- insert:
    - id: project-observability
      name: '@deepseek-ai/dsh-project-observability'
      config:
        enabled: true
        exporter:
          url: http://127.0.0.1:4318/v1/traces
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 为 false 时不构建 tracer、传输或监听器。 |
| `exporter.url` | 启用时必填 | 完整 HTTP(S) OTLP traces 端点（如 `/v1/traces`），加载时校验。 |
| `exporter.*` | SDK 默认值 | 显式超时、header、压缩、agent 与 keep-alive 设置；不继承环境凭据。 |
| `processor.maxQueueSize` | `2048` | 缓冲的已结束 span 数量，超出后 SDK 丢弃新 span。 |
| `processor.maxExportBatchSize` | `512` | 每个 OTLP 请求的已结束 span 数，不能超过队列大小。 |
| `processor.scheduledDelayMillis` | `5000` | 未满批次最长等待时间。 |
| `processor.exportTimeoutMillis` | `30000` | 单批传输超时监控。 |
| `shutdownTimeoutMillis` | `3000` | 结束未闭合 span 并清空 tracer provider 的外部期限。 |

启用时若缺少合法 HTTP(S) 端点则加载失败。`shutdown()` 会结束所有未闭合的项目、Run、工具与验证 span，使其到达 collector，然后在配置期限内中止剩余发送。卸载插件时通过 Cordis effect 执行同样的关闭流程。

每个项目对应一个名为 `project` 的根 span，带 `pcs.span.kind=project` 与 `pcs.project.id`。已提交的 `run.created` 审计条目开启子 `run` span；`run.state_changed` 写入 `pcs.run.status`；`run.ended` 结束该 span。`tool/call` Session 事件开启 `tool.<name>` span，父级为该会话的活动 Run（主会话则为项目 span），`tool/result` 以 `pcs.tool.outcome=ok|error` 结束它。名为 `verification.<kind>` 的验证 span 覆盖转为 `verifying` 或 `done` 的 `task.state_changed`、`worker.test`、`review.reported` 与 `artifact.checked`。每个已提交审计条目还会发出即时子 span `audit.<action>`，携带 `pcs.audit.action`、`pcs.audit.command_id` 与 `pcs.audit.correlation_id`，把 span 关联回项目现有审计链。

<a id="understand-the-implementation"></a>
## 理解实现

`src/index.ts` 在构造函数中校验配置，并在 `Service.init` 中连接通道。它注入 `ctx.otel`，通过 `ctx.otel.createTraceReporter()` 创建一个 trace 通道；共享服务负责 OTLP JSON 传输、SDK 批处理以及真实 trace/span 标识。插件读取 `session/event` 的工具边界，以及只读的 `workspace/project-audit` 事件获取项目审计条目，从不写入项目或 Session 状态。

span 属性全部来自 `SAFE_ATTRIBUTE_NAMES` 的固定白名单。动作名、标识与状态必须先匹配有界 token 模式才导出；不匹配的 target 会被省略，`reason`、工具参数、工具结果、消息正文和错误文本从不读入属性。trace 与 span 标识由 OpenTelemetry SDK 生成，project、Run、验证、审计与工具 span 通过显式父级 span 关联，同一项目共享一个 trace。

<a id="further-exploration"></a>
## 进一步探索

- [OTel 服务](../../telemetry/otel/README.zh.md) — 共享通道工厂与传输归属。
- [Workspace 注册表](../workspace/README.zh.md) — `workspace/project-audit` 事件报告的项目审计记录。
- [Workspace 子系统](../../../docs/subsystems/workspace.zh.md) — 项目审计、Run 与任务契约。
- [可演进性演练](../../../docs/cookbook/evolvability-drill.zh.md) — 可复跑的 provider 替换与升级/回退流程。

<a id="model-experience"></a>
## 模型体验

无；本包只上报服务端遥测，不向模型输入或工具输出添加任何内容。

#### KV Cache 影响

无；上报不改变模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 项目根 span 在进程生命周期内保持开启，仅在关闭时导出；崩溃可能丢失根 span，而已经结束的子 span 仍留在 collector。
- trace 与 span 属性为尽力而为的内存投递，没有持久 outbox 或 collector 确认。
- 仅报告经共享项目更新路径写入的已提交审计条目、记忆暂停/恢复与历史导入/移除；项目删除回执与导入的项目归档不发出 `workspace/project-audit` 事件。
- 验证 span 记录决策时刻而非完整验证耗时；实际工具工作由其自身工具 span 表示。
- 仅当 Session 是项目主会话或关联活动 Run 时才产生工具 span；无关 Session 不产生 span。
- 本包不导出指标或日志，也不把 trace context 传播到模型请求或外部工具。

<a id="dev-note"></a>
### 开发备注

无。
