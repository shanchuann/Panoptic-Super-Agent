---
description: "面向宿主维护者的项目记忆说明。保存已确认的事实，核对来源，按权重与复习维护，执行整合并删除。"
kind: "package-reference"
---

# @deepseek-ai/dsh-memory

[English](README.md) | 中文

## 概述

保存项目所有者明确确认的事实。在同一项目的其他会话中查找记忆，核对摘录和原始消息，按可配置的权重策略强化或复习记忆，也可撤销保存并保留对话历史。宿主通过独立存储域提供 `ctx.memory`。所有者可触发一次整合，生成可恢复的合并与归档建议；也可显式把一条事实分享给另一个项目，而不以语义相似度作为分享规则。自动注入有独立开关，默认仍为关闭。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

与[工作区注册表](../workspace/README.zh.md)和[存储域](../../storage/storage-domain/README.zh.md)一起加载插件。启用 `enabled` 可以检索和显式写入，插件默认关闭。关闭时仍会完成已开始的项目清理。单独启用 `inject` 可在所有者发言时加入相关摘要；默认仍为 `false`。模型未声明上下文容量时跳过注入。单独启用 `shadow` 可在所有者发言时记录不含内容的候选观察，不把记忆加入模型请求；默认 `false`，在 `inject` 启用时忽略。每条观察只保存标识、时间、渲染后的 UTF-8 字节数与模型声明的上下文容量，绝不保存请求、摘要或摘录。调用 `observeShadow` 写入一条记录，调用 `shadowObservations(project, owner, limit)` 按最新在前列出记录。每次默认返回八条，可用 `maxHits` 调整。`maxContextBytes` 默认 2,048。另按模型上下文容量的 15% 限制字节数，每个可用词元最多对应一个 UTF-8 字节。

启用权重后，`observeShadow` 对同一批命中和同一预算分别应用归档、注入和温热阈值。对照记录只关联观察及其项目，另存策略摘要、数量和字节数。`shadowReport(project, owner)` 汇总主机最近七个自然日内的全部观察，不受原始记录分页上限影响。旧配置或缺少对应对照的观察只计入每日统计。报告不含项目、会话或事实标识。暂停后禁止读取，删除项目会清理两张表中的相关记录。

调用 `remember` 时传入项目、摘要、类型、已确认的来源摘录及其会话标识和事件序号。可选的 `source`、`stability` 和 `confidence` 字段记录来源与策略输入，不改变默认的所有者确认路径。[会话控制器](../../api/session-controller/README.zh.md)会核对摘录是否出自当前所有者消息。用 `recall` 检索，用 `get` 按标识查看事实，拿返回的 `evidence_id` 调用 `evidence` 查看摘录和事件位置。用 `pin` 调整优先级，用 `forget` 删除有效或已归档的事实，用 `receipts` 查询删除时间。

权重按 `I = clamp(type_base × source_multiplier × confidence)`、`S = min(maxStabilityDays, stabilityDays × stability_scale × (1 + reinforcement × uses))` 与 `w = max(floor, I × exp(−elapsedDays / S))` 计算。置顶事实的权重恒为 1。`permanent` 稳定度或 `weights.decay=false` 跳过时间衰减，`ephemeral` 稳定度可带生存期。`weights` 下可配置 `types`（每种类型的基值与初始寿命）、`sources`、`stabilities`（衰减、缩放与生存期）、`defaultConfidence`、`defaultStability`、`reinforcement`、`maxStabilityDays`、`floor`、`decay`、`enabled` 与 `thresholds`（hot、warm、inject、archive、purge 与 review）。`describe` 和 `weight` 只计算派生值、层级与陈旧状态，不写入。低权重不会删除事实，显式检索仍会返回；只有注入会过滤已过期或低于注入阈值的事实。阈值顺序在加载时校验。

强化只接受 `task_passed`、`artifact_accepted` 与 `user_confirmed`。`reinforce` 增加使用次数、推进最近使用时间，并记录一条不含内容的强化事件。`recordReview` 记录 `kept` 或 `reinforced` 复习并重新排期；`reviews` 列出复习与强化历史。`reviewSchedule` 按 `lastUse + S × ln(1 / θ_review)` 返回将到期与已逾期的条目，`dueReviews` 只返回已逾期条目。设置 `reviews.enabled=false` 会拒绝新的强化与复习并返回空排期。置顶与不衰减事实不排期。

`consolidate` 只在所有者调用且 `consolidation.enabled` 为真时运行。它按类型与规范化摘要分组，为重复事实提出 `merge`，为低于归档阈值或超过临时生存期的事实提出 `archive`。建议通过 `suggestions` 持久化，只携带标识与原因。`applyConsolidation` 归档重复或陈旧事实，但保留摘要与证据；`rollbackConsolidation` 恢复仍由该建议归档的事实，`archivedFacts` 列出这些可恢复记录。被遗忘的事实不会被回滚复活。`forget` 也接受已归档事实。设置 `consolidation.enabled=false` 会禁用新运行、应用与回滚；不会自动启动后台或空闲定时任务。

项目记忆默认隔离，语义相似度不会跨项目共享。分享时由来源所有者调用 `share(project, owner, factId, targetProject)`；目标项目必须存在且未暂停，重复分享同一事实会返回已有记录。`unshare` 接受来源或目标项目的所有者，`shares` 列出显式分享记录。目标项目中的 `recall`、`get` 和 `evidence` 为共享结果附加 `origin`（来源项目、事实与分享标识），注入上下文增加 `source_project`。暂停来源项目会隐藏共享读取；取消分享、遗忘事实或删除任一项目都会移除分享。设置 `sharing.enabled=false` 会禁用新分享与共享读取。分享管理目前只通过宿主服务暴露，现有模型工具不提供分享入口。

本地导出项目历史时，宿主将当前项目和主会话传入 `exportFacts`。它按标识返回全部有效事实的旧版可移植投影，不受检索条数限制。扩展类型映射到最接近的可移植类型（`anti_pattern` 映射为 `constraint`，`intention` 映射为 `decision`，`entity`、`event` 与 `scratch` 映射为 `fact`），可移植来源始终是所有者确认的 `user_explicit`。需要包含策略元数据的完整存储记录时使用 `activeFacts`。保存、调整置顶、复习、整合或删除期间导出返回 `busy`。服务关闭、所有者不可用或来源不匹配时停止导出。

所有者可逐页查看记忆，按所见版本调整置顶或遗忘。暂停项目记忆后，重启仍会阻止检索、注入、影子观察、编辑、复习、整合、分享和导出。恢复后供模型使用需重新授权。旧记忆的敏感内容不进入搜索结果、模型上下文或导出文件，所有者仍可遗忘这条记忆。

用 `pnpm exec tsx scripts/memory-isolation-eval.ts --out <report.json>` 运行本地隔离评测。它创建临时数据库，覆盖 Recall@8、陈旧注入、删除彻底性、注入词元占比、跨项目拒绝、显式分享来源标注、默认关闭注入开关与不含内容的影子观察开关，输出 JSON 报告，任一检查失败时以非零状态退出。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`memory` 域保持版本 1，事实与来源一起校验。一次持久化写入同时用删除标识替换摘要和摘录，只保留回执标识、所属项目和时间。复习、整合建议、分享与影子观察分别存放在 `reviews`、`suggestions`、`shares` 与 `observations` 表。旧表写入的记录仍可读取，因为新增事实字段全部可选，默认值来自当前权重策略。数据格式损坏会阻止服务启用。

临时 SQLite 检索索引在每次写入后关闭，下次检索时重建。共享事实投影到按接收项目划分的另一份临时索引，每个结果再关联回来源事实与分享记录。删除项目先等待已接受的写入，再清除事实、回执、复习、整合建议、进出的分享与影子观察。遗忘一条事实会在同一提交操作中删除它的复习、分享与待处理建议。启动时先按所有记忆表核对项目删除记录，完成清理后才接受查询。应用与回滚建议通过存储域写队列修改事实状态；回滚跳过归档后被遗忘的事实。

会话保留历史消息、已有工具回复和已使用的上下文。遗忘会阻止后续召回，原会话及其备份仍然保留。此存储域不支持加密存放机密，请勿在摘要和摘录中包含凭据。自动注入在独立的为期一周影子观察完成前保持关闭。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [来源校验与记录](src/schema.ts)
- [权重、衰减与复习策略](src/weights.ts)
- [项目检索](src/search.ts)
- [隔离评测脚本](../../../scripts/memory-isolation-eval.ts)
- [持久化与策略检查](tests/advanced.spec.ts)

-----

<a id="model-experience"></a>
## 模型体验

### 召回和显式修改

#### 模型看到什么

模型调用 `memory_search` 查找摘要和原文句柄。所有者确认 `memory_write`、`memory_pin` 或 `memory_forget` 提出的改动。显式开启自动召回后，运行时上下文包含相关且未陈旧的摘要与证据标识，来自其他项目的共享事实带 `source_project`。只有单独查询证据时才会返回对应摘录。权重、复习排期与整合建议属于宿主服务数据，本身不增加模型输入。

#### Token 影响

工具定义、参数、回执和纳入上下文的事实都会占用请求空间。检索上限、注入阈值和上下文配额限制返回的摘要；隔离评测报告注入部分的近似词元占比。

#### KV Cache 影响

已登记的工具会影响请求头。上下文发生变化时会新增用户角色消息，已有消息仍可作为缓存前缀。

## 已知限制与延期工作
<a id="known-limitations-and-deferred-work"></a>

- 字面匹配和全文检索可能漏掉换一种说法的查询。除所有者显式分享外，每条记忆只属于一个项目。请将机密保存在记忆库之外。
- 影子模式可记录候选观察，但尚未收集真实使用与要求的为期一周影子观察；自动注入保持默认关闭，权重阈值也尚未基于真实任务标定。
- 整合仅由所有者触发，没有空闲或周期性后台运行。每条建议只处理一组重复事实或一个归档候选，不会归纳更高层的概念。
- 可移植项目历史格式只接受五种旧类型和所有者确认来源。`exportFacts` 会映射扩展类型；需要无损策略元数据时使用 `activeFacts`。扩展可移植格式需要与工作区协同修改。
- 复习与整合记录按设计不含内容。选定权重参数及未来标定报告仍需要专门的任务分布。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景，点击展开</summary>

用 `pnpm exec vitest run packages/workspace/memory/tests` 运行聚焦检查，用 `pnpm exec tsx scripts/memory-isolation-eval.ts` 运行隔离评测。这些命令不会启用自动注入。

</details>
