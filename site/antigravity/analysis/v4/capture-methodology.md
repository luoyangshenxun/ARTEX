# ARTEX v4 — Antigravity runtime capture methodology & analysis record

Date: 2026-11-30 / 2026-12-01. Machine: Windows 11. Purpose: confirm the agy CLI and Hub
request fingerprints on the wire (not just static), to drive the Subway `antigravity_client`
work. All generation requests go to the official `cloudcode-pa` `/v1internal:*` endpoints;
captures are of the official clients' own traffic (passive), secrets redacted.

## Samples
- agy CLI 1.5.20 (windows-amd64), SHA-512 verified against the official cli-updater manifest.
- Antigravity Hub desktop app 2.36.0 (windows-x64), SHA-512 verified; `language_server.exe`
  extracted from the installer with 7z. Both from `storage.googleapis.com/antigravity-public`.

## Capture chain (the key enabler)
The cloudcode-pa generate endpoint returns `400 "User location is not supported"` for
DATACENTER egress IPs even in a supported country, while loadCodeAssist/fetchUserInfo still
return 200. A RESIDENTIAL/ISP IP passes. Working chain:

```
client (agy / Hub language_server)
  → mitmproxy :8899  (upstream = 127.0.0.1:7000, --upstream-auth user:pass, addon=capture_addon.py)
  → relay.py :7000   (CONNECT-tunnels to the overseas-only residential proxy via clash 7897)
  → residential proxy (NTT ISP, US)
  → Google
```
- `capture-harness/relay.py`: exposes an overseas-only residential HTTP proxy at a local port by
  tunnelling to it through clash (7897). Edit CLASH/RESI constants for your proxies.
- `capture-harness/capture_addon.py`: mitmproxy addon; logs only cloudcode-pa `/v1internal:*` and
  Google OAuth, preserves request header order, redacts Authorization/token/secret/code to
  sha256 prefixes, records SSE response markers (finishReason / continuationToken / thoughtSignature).
- agy honours `AGY_CA_CERT` (point at mitmproxy's CA — no OS store change). The Hub language_server
  (Go) trusts the mitmproxy CA via the Windows CurrentUser Root store (`certutil -user -addstore Root`,
  no admin). Both honour `HTTPS_PROXY`.

## Steps run (Windows)
1. `irm https://antigravity.google/cli/install.ps1 | iex` (with DefaultWebProxy=7897) → agy.exe.
2. `agy acp --login` through mitmproxy; fed the pasted authorization code via a `tail -f` stdin FIFO.
3. `agy -p "..."` for generate + tool-call capture.
4. Hub: 7z-extract the app, launch `Antigravity.exe` with HTTPS_PROXY=8899; log in in the GUI; send a chat.
5. Residential proxy added when datacenter IP hit the 400; verified egress with `ipinfo.io`.

## Static helpers (for binaries)
- `capture-harness/scan.cjs` / `scan2.cjs`: string/strings scans of the Go PE for auth storage,
  env vars, UA format, keyring service names.
- `tools/pe-disasm.exe '<func-regex>'`: disassemble named Go functions (e.g. `build.ClientInfo`
  to pull the embedded product cl). agy stores its OAuth token in Windows Credential Manager
  (service `Antigravity CLI`); env vars `AGY_CA_CERT`, `AGY_ACCOUNT`, `HTTPS_PROXY`.

## Analysis prompts / approach (for reuse)
When comparing a new capture or binary against the baseline, the per-dimension checklist is:
endpoint, HTTP version, UA (family / version / cl / comments), header set + order, OAuth
(client_id / scopes / redirect / PKCE / token exchange), request wrapper keys, requestId format,
`request.labels.trajectory_source`, metadata (ideType), generationConfig (thinkingLevel enum
form), systemInstruction `<identity>` text, tools list, thoughtSignature round-trip, continuation
(continuationToken + finishReason), usageMetadata snapshot semantics. Mark each
match / match-single-leg / different / pending-capture, and note evidence level
(E2 instruction, E3 type/const, E5 needs capture). The survey of public projects used one
subagent per 2 repos with this same dimension checklist plus an issue review (bans/403/429/
signature/project-id) — see `../subway-contract-diff.md` lineage.

## Key results
See `cli-vs-hub-runtime.md` for the confirmed CLI-vs-Hub table. Headline: the server-side
CLI-vs-Hub marker is `request.labels.trajectory_source`
(`CORTEX_TRAJECTORY_SOURCE_CLI` vs `CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT`), not the UA; both
clients send the real `<identity>You are Antigravity … AI assistant … solve their task</identity>`
(295 B), which differs from the text Subway had been injecting (from Antigravity-Manager).
