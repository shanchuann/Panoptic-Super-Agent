---
kind: upgrade-guide
description: "PCS Web restricts model endpoints, redirects and reuse of credential references."
---

# Bind each model credential to its endpoint and protocol

English | [中文](guide.zh.md)

## Change

After 0.2.1-rc.3, PCS Web checks `llm-pi-ai` provider endpoints when loading or editing a profile. Existing non-loopback HTTP addresses, URLs with embedded credentials, query strings or fragments, and a shared `apiKeyEnv` for different endpoints or protocols can prevent a profile from loading. Model discovery and supported HTTP inference routes refuse redirects. The editor checks custom connections before saving. Project roles use the selected model until you configure `projectModels`.

## Migration

1. Close PCS and keep a separate, restorable copy of the previous installation, profile settings and project data. Keep credentials in their existing store. Never put key values in a settings file.
2. Inspect `llm-pi-ai.providers` in your profile, overlay and Web settings. Set `baseURL` to the final HTTPS prefix or a loopback HTTP prefix. Remove embedded credentials, queries, fragments and authentication headers. Keep the API protocol paired with that endpoint. Use a distinct authorized credential reference for each different destination or protocol.
3. Start `pnpm pcs web`, open Models and check the selected provider. For a custom route, confirm the advertised models and test the connection only with permission to contact the endpoint. Reopen a saved project and check the previous conversation, artifacts and current selection before resuming.
4. If the profile fails to open, stop PCS. Restore the previous installation and its matching data copy in a separate directory. Keep the failed upgrade for inspection. Reconcile any missing tool receipt before retrying the task. This settings change does not migrate Session logs.
