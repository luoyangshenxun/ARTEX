# agy CLI vs Hub — runtime capture comparison (2026-12-01)

Both captured through mitmproxy (client → mitmproxy:8899 → clash 7897 → Google), account `machinemp249@gmail.com`. Generation returned `400 User location is not supported` because the clash egress is a datacenter IP (`136.0.37.205` AS8796 FASTNET DATA INC); the request-side fingerprint is captured regardless. Secrets redacted to sha256 prefixes.

Samples: agy CLI 1.5.20, Antigravity Hub desktop app 2.36.0 (language_server).

## Same for both
- Endpoint: `https://daily-cloudcode-pa.googleapis.com`, HTTP/1.1, `Accept-Encoding: gzip`.
- RPC: `POST /v1internal:streamGenerateContent`.
- Header order: `Host, User-Agent, Content-Length, Authorization, Content-Type`(application/json)`, Accept-Encoding`. **No `X-Goog-*`, no `gl-node`/`X-Goog-Api-Client`.**
- OAuth: client_id `1071006060591-tmhssin2h21lcre235vtolojh4g403ep…`, secret sha256 `1d2f041093fd…` (matches Subway's). Scopes: cloud-platform, userinfo.email, userinfo.profile, cclog, experimentsandconfigs, aicode, **openid**. PKCE S256, `prompt=consent`, `access_type=offline`. Token endpoint `oauth2.googleapis.com/token`, `grant_type=authorization_code`.
- `loadCodeAssist` metadata: `{"ideType":"ANTIGRAVITY"}` only — no ideName/ideVersion/platform/pluginType.
- Generate wrapper keys: `{project, requestId, request, model, userAgent, requestType}`. **No** `userPromptId`, `enabledCreditTypes`, or `subclientType` in the generate wrapper.
- `project` = `aicode-consumers` (this account tier).
- `userAgent` body field = `"antigravity"`.
- `requestId` = `<requestType>/<cascadeUUID>/<unixMillis>/<trajectoryUUID>/<step>` (agent) or `<requestType>/<uuid>` (checkpoint/no-prompt-id).
- Inner agent request: `contents, systemInstruction, tools, labels, generationConfig, sessionId`. No `continuationToken` on the first leg.
- `generationConfig`: `maxOutputTokens 262144`, `thinkingConfig{includeThoughts:true, thinkingLevel:"HIGH"}` (string enum).
- `sessionId`: signed int64 string hash.
- Identity opening (real, both): `<identity>\nYou are Antigravity, a powerful agentic AI assistant designed by the Google Deepmind team.\nYou are working with a USER to solve their task.…` — **both differ from Subway's** `agentic AI **coding** assistant … **pair programming** … files open/cursor` (that text came from Antigravity-Manager, matches neither live client).

## Different (the client-identity axis)
| | CLI (agy 1.5.20) | Hub (app 2.36.0) |
|---|---|---|
| UA family | `antigravity/cli/1.5.20` | `antigravity/hub/2.36.0` |
| UA comment | `…; cl=1031873201; auth_method=consumer` | `…; cl=1031268331` (NO auth_method) |
| product cl | 1031873201 | 1031268331 |
| **labels.trajectory_source** | `CORTEX_TRAJECTORY_SOURCE_CLI` | `CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT` |
| systemInstruction size | 21378 B | 38154 B (same opening, longer body) |
| tools | 15 | 18 (+list_plugin_accounts, update_focus, search_marketplace) |
| version manifest | cli-updater `/manifests/<platform>.json` | hub-updater `/manifest/latest-<arch>-<os>.yml` |
| aux calls | — | `requestType=checkpoint` title-gen on gemini-3.5-flash-lite |

`labels` shape (both): `cascade_id, root_cascade_id, trajectory_id, request_id (<traj>-<step>), last_step_index, model_enum (MODEL_PLACEHOLDER_M532), trajectory_source, used_claude, used_claude_conservative, used_non_gemini_model`.

## Implications for Subway (`antigravity_client = hub | cli`)
Per client, set: UA family + cl (hub 1031268331 / cli 1031873201), `auth_method=consumer` comment only for CLI, and (if labels are sent) `labels.trajectory_source` = CASCADE_CLIENT (hub) / CLI (cli). Everything else is shared. Replace Subway's injected identity with the real per-client text (hub-systeminstruction.txt / cli-systeminstruction.txt), or stop injecting and pass the client's own. The `cl` values track the hub vs cli version lines independently — auto-update must use the matching manifest per client.

Open: continuation/MAX_TOKENS on the wire (needs a residential supported-region egress so content generates); `agy acp --agent` 4x-billing requestType.

## Continuation trigger test (2026-12-01)
Prompt: print integers 1..6000 inline (no tools). Result: all 6000 lines in **one** streamGenerateContent leg, `finishReason STOP`, no `continuationToken`, no `MAX_TOKENS`. So continuation does NOT trigger on ordinary long output (maxOutputTokens is 262144); it needs output to genuinely exceed that budget or a server-side CONTINUATION checkpoint, both rare in practice. The continuation contract (cli-continuation-stream.md) stands on static evidence; runtime did not contradict it. Subway's continuation support should stay opt-in/defensive, not a hot path.

## Tool-call + signature round-trip (runtime-validated, both clients)
agy and Hub both round-trip REAL thoughtSignature bytes on functionCall parts across legs (observed lengths 480/576/704/1024 — real per-call signatures, never the 32-char skip_thought_signature_validator placeholder). Confirms Subway's signature_replay direction is correct and the placeholder is a fingerprint tell.
