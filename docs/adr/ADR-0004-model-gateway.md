# ADR-0004 Model gateway and tiered routing

English | [中文](ADR-0004-model-gateway.zh.md)

- Status **Accepted**. On 2026-11-07 the user chose strong models for Lead and Verifier, allowed less expensive Worker models, requested escalation after failure and chose BYOK for the first release. Users supply the endpoint and key.
- Decision maker User | Recorded by Lead | Basis [.ome/DESIGN.md](../../.ome/DESIGN.md), [.ome/design/projects.md](../../.ome/design/projects.md), [.ome/research/05-superagent-landscape.md](../../.ome/research/05-superagent-landscape.md) and ADR-0001.
- Related decisions ADR-0003 (projects) and ADR-0005 (memory).

## Background

The foundation already provides model adapters in `packages/llm` through `LlmAdapter`, `ctx.llm.registerAdapter` and `listProviders`. Each Session snapshots its `ModelSelection` before step assembly. The product needs a single entry point for multi-model routing, fallback, multimodal capabilities, usage accounting without billing and model tiers by role. The user wants to focus on results, so the system must control resource use without requiring a new model choice for every turn.

## Decisions

### D1 One gateway entry point

- Add a Host model gateway with a single resolution step, `resolve(request) → Spec`.
- Include the provider, model, reasoning effort, capabilities (text, images, audio, tool calls, caching and context window), timeout and retry policy, step and duration limits and fallback chain in `Spec`.
- Select and constrain existing adapters. Resolve the request before step assembly and preserve the snapshot semantics of `ModelSelection`.

### D2 Route by role

| Role | Tier | Constraint |
|---|---|---|
| Lead (planning, integration and user interaction) | Strong | Preserve the strong default |
| Verifier (verification) | Strong, preferably from a different provider or model family than the executor | Preserve independence and apply deterministic L0 scripts first |
| Builder (execution) | Medium | Require coding and tool use. Escalate after repeated failure |
| Researcher / Writer | Low cost | Favor reading and produce summaries and structured material |

- Route on role, complexity (estimated steps, context length and tool requirements), remaining steps and time, and previous failures.
- Declare tiers in role presets with `model: {tier, name?, effort}`. Keep this mapping configurable.
- Users may override the policy for a project, for example to use strong models throughout. Audit overrides.

### D3 Escalation and fallback

- Escalation. After two consecutive failures of the same task or subtask, retry once on a strong model. If it still fails, involve a human or choose a fallback plan.
- Original fallback rule. Timeouts, rate limits, authentication failures and exhausted step or time budgets would advance the `Spec.fallback` chain. Record the reason for each switch.
- Preserve approvals, read-only defaults and tool allowlists on every fallback.

> Current local acceptance. Stop on authentication failure, cancellation, exhausted budgets or an unknown tool result. Only switch on eligible failures within the remaining budget. See [G-001](../../.ome/evidence/G-001/acceptance.md).

### D4 Usage records and resource limits

- Record provider, model, input, output and cached tokens, elapsed time, steps, retries and calling role for every request.
- **Exclude cost accounting and billing displays.** The user plans to access model APIs through a subscription after development.
- Exceeding the duration, step or retry limit triggers `limit_stopped` and preserves intermediate artifacts.

### D5 Multimodal capabilities

- Declare image and audio input, tool call format, caching and maximum context explicitly in `Spec`.
- If a capability is missing, select a compatible model or report the limitation with an alternative. Do not silently degrade to text.

### D6 Bring your own key in the first release

- **Users supply their own provider accounts and handle billing.** Settings accepts a base URL and API key. Users can also specify a Messages-compatible or OpenAI-compatible protocol and allowlisted extra headers.
- Map each of `strong / medium / cheap` to a model ID. One endpoint can supply multiple models. Routing selects the role’s tier.
- Use the foundation’s credentials service. Store only a **reference name** in configuration. Keep key values in the local credential store and exclude them from configuration exports. Settings shows only whether a credential exists and where it came from. Rotation takes effect on the next request.
- **Test connectivity before saving.** Make one minimal request for a model list or a one-token completion. Report invalid addresses, rejected credentials, protocol mismatches and unavailable models with actionable errors.
- Keep keys out of sandboxes and logs and redact errors. Require `https` except for `http://localhost` and `http://127.0.0.1`. Accept only allowlisted custom header names.
- Provide protocol defaults for tool calls, images, caching and context size. Permit user overrides and report missing capabilities explicitly.
- Keep tier mappings independent of providers. Optional future presets must preserve BYOK as the default.
- Users obtain the endpoint and key through a subscription. The system collects no price data and displays no monetary amounts. It sets no spending cutoffs.

## Alternatives considered

| Alternative | Reason for rejection |
|---|---|
| Choose a model manually for each conversation | Burdens users who want to focus on results. Poor choices increase usage or quality risk |
| Use the strongest model everywhere | Resource use is hard to control. Subagents can multiply token use by about 15 |
| Route inside adapters | Conflicts with the adapter interface and prevents consistent accounting and audits |
| Add an external gateway | Adds a failure point and another route for data to leave the device. v0.1 prioritizes local operation |

## Consequences and risks

- Benefits. Control quality and usage by tier, configure role mappings, observe fallbacks and support independent verification.
- Cost. Maintain capability declarations and routing rules and test combinations of models.
- Risks. Less expensive models may perform poorly with tools or long contexts. Apply role-specific capability checks and A/B tests. Restrict cross-provider use to verification to contain cost and compliance exposure. The review found licensing questions about the Claude Agent SDK, so the project adopts concepts only and imports no SDK code.
- BYOK risks. Check connectivity and give clear errors for incorrect endpoints or protocols. Protect keys using credential storage, log redaction and sandbox isolation. Validate capabilities before execution. Providers remain the user’s responsibility, with fallback and explicit failure reporting.

## Revisit conditions

- A single model can meet capability and resource requirements, allowing a single tier with caching.
- Providers adopt a common capability negotiation standard.
- Evidence shows that different prompts or tools can make the same model an independent verifier.
