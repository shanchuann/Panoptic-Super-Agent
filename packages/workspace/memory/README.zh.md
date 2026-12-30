---
description: "面向宿主维护者的项目记忆说明。保存已确认的事实，核对来源并按项目删除。"
kind: "package-reference"
---

# @deepseek-ai/dsh-memory

[English](README.md) | 中文

## 概述

保存项目所有者明确确认的事实。在同一项目的其他会话中查找记忆，核对摘录和原始消息，也可撤销保存并保留对话历史。宿主通过独立存储域提供 `ctx.memory`。自动注入有独立开关，默认关闭。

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

与[工作区注册表](../workspace/README.zh.md)和[存储域](../../storage/storage-domain/README.zh.md)一起加载插件。启用 `enabled` 可以检索和显式写入，插件默认关闭。关闭时仍会完成已开始的项目清理。单独启用 `inject` 可在所有者发言时加入相关摘要。模型未声明上下文容量时跳过注入。每次默认返回八条，可用 `maxHits` 调整。`maxContextBytes` 默认 2,048。另按模型上下文容量的 15% 限制字节数，每个可用词元最多对应一个 UTF-8 字节。

调用 `remember` 时传入项目、摘要、类型、已确认的来源摘录及其会话标识和事件序号。[会话控制器](../../api/session-controller/README.zh.md)会核对摘录是否出自当前所有者消息。用 `recall` 检索，用 `get` 按标识查看事实，拿返回的 `evidence_id` 调用 `evidence` 查看摘录和事件位置。用 `pin` 调整优先级，用 `forget` 删除事实，用 `receipts` 查询删除时间。

本地导出时，宿主将当前项目和主会话传入 `exportFacts`。返回内容按标识排序，包括全部有效的已确认事实及批准的摘录副本，不受检索条数限制。保存、调整置顶或遗忘期间返回 `busy`，请等待写入结束再读。服务关闭、所有者不可用或来源不匹配时停止导出。

所有者可逐页查看记忆，按所见版本调整置顶或遗忘。暂停项目记忆后，重启仍会阻止检索、注入、编辑和导出。恢复后供模型使用需重新授权。旧记忆的敏感内容不进入搜索结果、模型上下文或导出文件，所有者仍可遗忘这条记忆。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`memory` 域一起校验事实和来源。一次持久化替换同时删除摘要和摘录，仅保留删除标识、所属项目、记录标识和时间。每次写入都会关闭临时 SQLite 检索索引，下次检索时重建。删除项目先等已接受的写入完成，再清除所有记录及删除回执。启动时先核对项目删除记录，完成清理后才接受查询。数据格式损坏会阻止服务启用。

会话保留历史消息、已有工具回复和已使用的上下文。遗忘会阻止后续召回，原会话及其备份仍然保留。此存储域不支持加密存放机密，请勿在摘要和摘录中包含凭据。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [来源校验](src/schema.ts)
- [项目检索](src/search.ts)
- [持久化检查](tests/memory.spec.ts)

-----

<a id="model-experience"></a>
## 模型体验

### 召回和显式修改

#### 模型看到什么

模型调用 `memory_search` 查找摘要和原文句柄。所有者确认 `memory_write`、`memory_pin` 或 `memory_forget` 提出的改动。开启自动召回后，运行时上下文会包含相关摘要和证据标识。只有单独查询证据时才会返回对应摘录。

#### Token 影响

工具定义、参数、回执和纳入上下文的事实都会占用请求空间。检索上限和上下文配额限制返回的摘要。

#### KV Cache 影响

已登记的工具会影响请求头。上下文发生变化时会新增用户角色消息，已有消息仍可作为缓存前缀。

## 已知限制与延期工作
<a id="known-limitations-and-deferred-work"></a>

- 字面匹配和全文检索可能漏掉换一种说法的查询。每条记忆属于一个项目，需要在已关联的所有者会话中检索。请将机密保存在记忆库之外。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景，点击展开</summary>

无。

</details>
