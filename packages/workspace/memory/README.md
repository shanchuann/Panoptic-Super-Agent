---
description: "Project memory for Host maintainers. Save confirmed facts, inspect their sources and remove them from a project."
kind: "package-reference"
---

# @deepseek-ai/dsh-memory

English | [中文](README.zh.md)

## Summary

Store facts that a project owner explicitly confirms. Search them in another conversation for the same project, trace each one to an excerpt and its original message, and withdraw it without editing the conversation history. The Host provides `ctx.memory` over a dedicated storage domain. Automatic context injection has a separate switch and defaults to off.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the plugin with the [workspace registry](../workspace/README.md) and [storage domain](../../storage/storage-domain/README.md). Set `enabled` to allow reads and explicit writes. The default is off. With access disabled, the service still completes pending project erasure. Set `inject` separately to include matching summaries on owner turns. Missing context capacity suppresses injection. The default search limit is eight matches, adjustable with `maxHits`. The default `maxContextBytes` is 2,048. A further cap limits the section to one UTF-8 byte per token in 15% of the advertised context.

Call `remember` with a project, a summary, a kind and the confirmed source excerpt with its Session identity and sequence. The [Session controller](../../api/session-controller/README.md) binds the excerpt to the current owner message. Use `recall` to search, `get` for a fact by ID and `evidence` with the returned `evidence_id` for the approved excerpt and event handle. Use `pin` to change priority. Use `forget` to remove a fact and `receipts` to inspect removal times.

For a local export, the Host passes the current project and primary Session to `exportFacts`. It returns a copy of every active confirmed fact and its approved excerpt, ordered by ID. The search limit does not apply. During a save, pin change or removal it reports `busy`. Wait for the write to finish and read again. A disabled service, an unavailable owner or a mismatched source stops the export.

The owner can inspect a page of facts and change pinning or forget a fact against the displayed revision. Pausing a project blocks recall, injection, edits and export across restarts. Resuming requires a fresh authorization for model use. A hidden legacy fact can be forgotten. Its text stays out of search results, model context and exports.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The `memory` domain validates each fact and source together. A single durable replacement removes the summary and excerpt, keeping only a deletion marker, project, identity and time. The disposable SQLite search index closes on every write and rebuilds on demand. Project deletion waits for admitted inserts and removes all rows, including receipts. Startup checks durable project deletions before serving queries. A malformed record blocks activation.

Session messages, including earlier tool responses and admitted context, stay in their original logs. Forgetting prevents further recall. It does not erase a Session or its backups. The domain has no encrypted secret tier. Keep credentials out of summaries and excerpts.

-----

<a id="further-exploration"></a>
## Further exploration

- [Source validation](src/schema.ts)
- [Project search](src/search.ts)
- [Durability checks](tests/memory.spec.ts)

-----

<a id="model-experience"></a>
## Model Experience

### Recall and explicit updates

#### What the model sees

The model calls `memory_search` for summaries and source handles. The owner confirms changes proposed by `memory_write`, `memory_pin` or `memory_forget`. When automatic recall is enabled, the runtime context includes relevant summaries and evidence IDs. Only a separate lookup returns the cited excerpt.

#### Token effect

Tool schemas, arguments, receipts and any admitted facts count toward request size. Search limits and the context allowance bound the returned summaries.

#### KV Cache effect

The registered tools affect the request header. A changed context contributes a new user message while earlier messages remain available for prefix reuse.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

- Literal and full-text queries can miss paraphrases. Records belong to a single project. Use an attached owner conversation to retrieve them. Keep confidential material outside the memory store.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
