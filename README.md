# Panoptic Super (PCS)

English | [中文](README.zh.md)

<div align="center">
  <img src="docs/assets/brand/pcs-banner.png" alt="Panoptic Super brand banner" width="100%">
  <p>An open-source, graph-first workspace for personal projects</p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-435E90" alt="MIT"></a>
    <a href="packages/"><img src="https://img.shields.io/badge/language-TypeScript-3178C6" alt="TypeScript"></a>
    <a href="packages/client/"><img src="https://img.shields.io/badge/UI-React%20%2B%20BeUI-355A80" alt="React + BeUI"></a>
    <a href=".ome/DESIGN.md"><img src="https://img.shields.io/badge/design-v1.2-435E90" alt="Design v1.2"></a>
  </p>
</div>

Panoptic Super is an open-source personal agent that runs on your machine with your own model endpoints and credentials. Project data and configuration stay in a local workspace.

Describe a goal in the project's main conversation. The project graph presents the tasks, evidence, and results. Reopen the project to pick up its conversation and recorded state.

## Design revision v1.2

Version 1.2 defines the architecture after external review and technical research.

| Area | Design |
|---|---|
| Three runtime loops | Interaction handles intent and direct answers, execution handles tasks and tools, and learning records memory. They share project state and have independent lifecycles. |
| Execution ledger and recovery | Tool calls with side effects record an idempotency key and commit state. Recovery checks the ledger for completed writes. |
| Capability grants | Authorized writes can proceed within the project workspace. Out-of-scope writes, deletion, payments, and external delivery require approval. |
| P1 scope | The first phase validates one recoverable project workflow with minimal interfaces for other modules. |
| Side questions | A read-only side panel can use the current snapshot. Bringing its findings into the main conversation requires confirmation. |

The execution design uses at-least-once invocation, idempotent side effects, and a persistent ledger. See ADR-0010 in the [architecture decisions](docs/adr/) and the [executable contracts](.ome/contracts/).

## Architecture

<img src=".ome/manual/architecture-overview.png" alt="Architecture overview" width="100%">

The experience layer presents project structure, progress, and tasks. The state layer stores projects, session events, and evidence indexes. The decision layer selects collaboration modes and coordinates execution and verification. The capability layer assembles context, memory, tools, and model access. The assurance layer handles governance, audit, resource limits, and contracts.

The project domain is the authority for collaboration state. Session events are append-only and replayable. The client reads project projections and submits changes through commands.

## Lifecycle and memory

<table>
  <tr>
    <td width="50%"><img src=".ome/manual/lifecycle.png" alt="Four-stage project lifecycle"></td>
    <td width="50%"><img src=".ome/manual/memory-layers.png" alt="Memory layers"></td>
  </tr>
  <tr>
    <td align="center">Inquiry, task, delivery, and iteration have explicit transition criteria</td>
    <td align="center">Evidence, episodes, facts, concepts, and profiles support traceable recall</td>
  </tr>
</table>

The project lifecycle applies to work that requires delivery. The interaction loop handles ordinary questions directly. Memory is scoped to the user, project, task, or agent. Semantic similarity alone does not share data across projects.

## First-phase workflow

P1 targets a complete, recoverable project workflow.

1. Install the application, configure a model endpoint, and test the connection.
2. Describe a project and confirm its goal, acceptance criteria, and exclusions.
3. Generate a task graph, run tasks, and associate evidence with the results.
4. Verify the delivery and preserve a rollback point.
5. Reopen the application, resume active work, and report progress using the recorded execution state.
6. Export, back up, or delete the project.

P1a establishes the core workflow. P1b adds the remaining interaction states and the delivery checklist. Recovery and the ledger are release criteria.

## Current features

The local workspace includes a project graph, bookshelf, timeline, and main conversation. Node history can be reviewed and cited from the main composer. Switching projects restores the corresponding conversation. A project without a registered main conversation reuses the first eligible conversation with history in its saved order. Settings cover model providers, the personal card, theme, recorded token usage, and manually maintained account balances.

## Known limitations

Project recovery can reconcile a supported local text write with its expected path, byte length, and SHA-256. An interrupted edit or command has no comparable postcondition and stays unresolved until reviewed. The project archive contains metadata and evidence references; keep the original files and Session logs separately. P-003 tracks execution checkpoints and process cancellation.

## Desktop and Web interface

The workspace uses React and BeUI. Shared buttons, inputs, switches, tabs, the project bookshelf and timeline, directory breadcrumbs, user message bubbles, activity animations, and the balance card use BeUI source and Panoptic's light, dark, and accent colors. The graph, ripple effect, rich-text editor, file operations, and execution records use project-specific components and data interfaces.

The client lives in `packages/client`. The [BeUI source, helpers, and MIT license](packages/client/ui-primitives/src/beui/) ship with the repository. The Web entry is `apps/web`. See the [frontend upgrade plan](.ome/design/frontend-upgrade.md) for page mappings and acceptance criteria.

## Repository structure

| Root entry | Purpose |
|---|---|
| `apps/`, `packages/`, `native/`, `vendor/`, `python/` | Product entry points, runtime packages, native extensions, vendored dependencies, and the Python SDK |
| `docs/`, `.ome/`, `website/` | Contributor docs, project specifications, acceptance evidence, and the documentation site |
| [`docs/assets/brand/`](docs/assets/brand/) | Brand graphics including the logo, brand mark, and design concept |
| `package.json`, `pnpm-*.yaml`, `Makefile`, `scripts/` | Workspace dependencies, pinned versions, and developer commands |
| `tsconfig*.json`, `tsdown.config.ts`, `vitest*.ts`, `pytest.ini` | TypeScript projects, bundling, and tests for the Host and client |
| `benchmarks/`, `snapshots/` | Benchmarks, recorded sessions, and test fixtures |

Follow the [Python SDK guide](docs/user/guide/python-sdk.md) to run the minimal `jsonrpc-agent` example. Use separate workspaces and sessions for independent benchmark tasks.

The base code was imported as a squash. Panoptic is maintained independently, with security fixes evaluated for selective backporting.

## Documentation

| Document | Coverage |
|---|---|
| [Design manual](.ome/manual/manual.pdf) | Version 1.2, architecture diagrams, and contracts |
| [Executable contracts](.ome/contracts/) | Project state, runtime loops, context assembly, memory lifecycle, and capability grants |
| [System design](.ome/DESIGN.md) | Layers, modules, decisions, and roadmap |
| [Scope](.ome/SCOPE.md) | Product boundaries and module acceptance |
| [Task graph](.ome/PLAN.md) | Work items, dependencies, and write scopes |
| [Decision register](.ome/DECISIONS.md) | Decisions and review criteria |
| [Architecture decisions](docs/adr/) | ADR-0001 through ADR-0010 |
| [Evaluation set](.ome/evals/tasks.jsonl) | Baseline tasks and metrics |

## Run locally

~~~sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run test
pnpm pcs web
~~~

The workspace pins Node 24.15.0 through `pnpm install`. PCS Web and Desktop store projects, sessions, settings, and credentials under `~/.pcs`. Set `PCS_HOME` to use a different data directory. Launch Desktop with `pnpm run start:desktop`.

- Select **New project** in the left sidebar and choose a directory. Open **Projects** in the bottom toolbar to browse existing projects on the horizontally scrolling bookshelf.
- Hover over a graph node for its preview. Click it to read its history. Use **Reference node** to add the source to the main draft.
- Drag the curved upper-left grip to resize the composer. Open the model menu from the composer. In model settings, select the provider protocol, enter its base URL and Panoptic API key, and test the connection.

## License

Panoptic uses the MIT license with copyright held by DeepSeek and 山川不念旧. See [NOTICE](NOTICE) for source attribution and [Third-Party Notices](THIRD_PARTY_NOTICES.md) for dependency notices.
