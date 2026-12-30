# ADR-0002 Fork strategy, refactoring scope and product roadmap

English | [中文](ADR-0002-fork-refactor-and-product-roadmap.zh.md)

- Status **Accepted** following the user’s verbal decision on 2026-11-05.
- Decision maker User | Recorded by Lead | Basis The user’s architecture brief and `.ome/BROWNFIELD-BASELINE.md`.
- Related decision ADR-0001 (D1–D6). The DSH foundation already covers most of these decisions.

## Background

The foundation is the MIT-licensed DeepSeek Harness v0.2.1-rc.3 developer preview. The user requested a refactor of the underlying behavior while preserving the existing features and user interface. The product is 万象超级智能体 / Panoptic Super. Validate on Web first, then build desktop clients for Windows, macOS and Linux. A later mobile app may control the desktop remotely. Maintain the fork independently, retain the original design where possible and comply with the open-source license.

## Decisions

### A. Fork the project and refactor the behavior inside the existing UI and application shell

- Clone the foundation with its Git history and MIT copyright notice. Add the project copyright line and NOTICE.
- **Retain** the Web and Desktop shells, client UI components, agent-loop, Session event log, tools registry, MCP client, sandbox, deliverables and plugin system.
- **Refactor the three areas the user named.**
  1. **Memory storage.** Extend Session logs and compaction with long-term writes, retrieval, forgetting and deletion on a replaceable backend.
  2. **Model calls.** Introduce a unified model gateway, routing, fallback and a common configuration entry for text, images and speech.
  3. **Session management.** Manage the Session lifecycle, goal-driven continuous work, multiple Sessions and multiple artifacts. Preserve the JSONL format and its migration chain to protect released data.
- Alternatives considered.
  - Plugins alone cannot deliver the requested changes to memory, models and Sessions.
  - A complete rewrite would cost too much and discard mature capabilities.
- Cost. The team must assess security patches for selective adoption and handle breaking upstream changes independently.

### B. Web, desktop and later mobile remote control

| Phase | Scope | Draft acceptance criteria |
|---|---|---|
| P1 Web | Confirm the UI and basic Sessions, tasks, tools, plugins and deliverables | Run `pcs web` locally, demonstrate the core path and complete the branding changes |
| P2 Desktop | Package the existing Electron shell on Windows, macOS and Linux | Start all three installers and share data with Web |
| P3 Mobile | Control the desktop client from an app. Leave the full agent on the desktop | Pairing, authentication, reconnection and auditable operations |

Remote control enables remote execution. It requires a separate ADR and stays outside P1 and P2.

### C. Branding and licensing

- Keep the original UI design where practical under MIT. Replace all visible branding with Panoptic Super / 万象超级智能体 and follow `BRAND_GUIDELINES.zh.md` to avoid implying endorsement by DeepSeek.
- Retain the MIT LICENSE and original copyright notice. Add the project copyright and keep `THIRD_PARTY_NOTICES.md` for third-party notices.

### D. Independent maintenance

- Maintain the fork independently and retain upstream commit history for traceability.
- Exception. A critical security issue warrants manual review of a targeted cherry-pick. Regular synchronization remains out of scope.

## Mapping the requested capabilities to DSH extension points in P1

| User-defined capability | DSH extension point | Notes |
|---|---|---|
| Agent-directed conversation | `core/agent-loop` hooks, `goal/*`, `plan/*` and a new autopilot plugin | Require resource limits and stop conditions |
| Iterative delivery and upgrades | `deliverables/*`, `goal-round-driver` and `schedule/*` | Versioned delivery with rollback |
| Plugins | `boot/plugin-manager`, `boot/plugin-market` and `ctx.tools` | Use the existing foundation |
| Long-term memory | A new memory plugin, `storage/*` and a Session projection | A primary refactoring target |
| Multimodal configuration | `llm/*` adapters, `attachment/*` and Settings | One entry point with capability-based routing |
| Long-horizon planning | `plan/*`, `goal/*` and `todo` | Share limits and stopping rules with automated conversation |
| Cross-domain tools | `ctx.tools`, `mcp/mcp-client` and `skill/*` | Combine presets across coding, chat and work |

## Consequences and risks

- R1. Fork maintenance includes security patches, dependency updates and Node and pnpm upgrades.
- R2. Memory, models and Sessions depend on one another. Establish baselines B-001 through B-004 before refactoring.
- R3. Reserve authentication and audit interfaces in P1 to avoid rework when P3 introduces remote control.
- R4. Inventory branding text and icons throughout the original UI, including `client/ui-brand-official`.

## Revisit conditions

- An upstream security fix requires a temporary exception.
- The P1 refactor requires changes to agent-loop semantics beyond the agreed scope.
- Mobile remote control fails its security review.
