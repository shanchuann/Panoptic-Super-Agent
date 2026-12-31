---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-31-project-side-note

[English](2026-12-31-project-side-note.md) | 中文

## 概述

项目旁路笔记经确认后使用独立的消息来源，记录预览版本、讨论串、序号和本机所有者确认。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-31-project-side-note
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-22-action-card-status"
    after: "b5bcc4375129682ddc308ccb1d86181f499cbe65467270a658023598158eea31"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-22-action-card-status"
    after: "c3008045d170c92c2a16166b2bbf64a06d4519326c87b35d4da994285784218f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-22-action-card-status"
    after: "c6cb7ef3f69d2c4b3ea1c1b1b6e554fbee34c66e06266871c5824fae17bf0086"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-22-action-card-status"
    after: "87208b9e7562908f129b429ac2db980e3f8e39ed709ababb3ae5b293392a7ac3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

历史消息保留原有来源标记。读取方按上下文文本处理新增来源，普通所有者操作仍要求用户来源。旁路笔记不授予工具权限，也不代表审批。所有者确认指定预览后，笔记才进入主会话。写入结果不明时阻止重放。

<a id="verification"></a>
## 验证

项目对话 Web 回放核验所有者确认、取消、拒绝写入和默认关闭。工作区、旁路回答和远程访问测试覆盖回执丢失、重启和访客拒绝。离线数据测试核验旁路快照保密和恢复前后字节一致。

<a id="dev-note"></a>
## 开发备注

无。
