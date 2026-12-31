---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-31-project-side-note

English | [中文](2026-12-31-project-side-note.zh.md)

## Summary

A confirmed project side note uses a distinct message source with a preview version, thread, sequence and local owner confirmation.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing messages keep their source tags. Readers handle new sources as contextual text and require a user source for ordinary owner actions. A side note carries no tool grant or approval. The owner confirms one preview before the note enters the primary Session. An uncertain write blocks replay.

<a id="verification"></a>
## Verification

The project conversation Web replay checked owner confirmation, cancellation, write denial and the disabled default. Workspace, side answer and remote access tests checked lost receipts, restart and guest refusal. Offline data tests checked private side snapshots and byte-preserving restoration.

<a id="dev-note"></a>
## Dev Note

None.
