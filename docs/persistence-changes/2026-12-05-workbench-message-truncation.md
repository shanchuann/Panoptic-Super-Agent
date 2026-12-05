---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-workbench-message-truncation

English | [中文](2026-12-05-workbench-message-truncation.zh.md)

## Summary

Allow a truncation block in the Lead's queued Team message excerpt. The recipient receives the original content through the existing inbox.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing blocks and the queued event's version stay valid. The v4 reader preserves extension objects in queued Team message content, and the previous Team projection retains unknown block tags as opaque JSON. This block is confined to the Lead's coordination log. It has no role in message delivery, the model transcript, or authorization.

<a id="verification"></a>
## Verification

The Team persistence and Workbench projection suites passed seven tests, including JSONL close and reopen for historical text and the truncation block without replaying the send.

<a id="dev-note"></a>
## Dev Note

None.
