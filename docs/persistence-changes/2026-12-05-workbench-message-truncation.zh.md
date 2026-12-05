---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-workbench-message-truncation

[English](2026-12-05-workbench-message-truncation.md) | 中文

## 概述

允许 Lead 的团队排队消息摘要带截断块，收件人仍通过现有收件箱接收原文。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-workbench-message-truncation
baseline: false
changes:
  - root: "event:team/message/queued"
    previous: "2026-09-16-session-format-v4"
    after: "d9f63b2e0d9d7e489df82017942077e5db5f446dadb3f4e83c3f5f06189847e9"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

原有内容块与排队事件版本仍有效。v4 读端保留团队排队消息里的扩展对象，旧团队投影将未知块保留为不透明 JSON。该块仅供 Lead 的协作日志使用，与消息投递、模型会话及授权无关。

<a id="verification"></a>
## 验证

团队持久化和工作台投影套件通过七条测试，包含关闭并重开 JSONL 后读取原有文本及截断块，且不重复投递。

<a id="dev-note"></a>
## 开发备注

无。
