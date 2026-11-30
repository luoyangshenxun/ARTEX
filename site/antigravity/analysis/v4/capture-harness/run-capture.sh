#!/usr/bin/env bash
# One-shot agy fingerprint capture.
# Prereqs (already done this session): mitmproxy installed, mitmproxy CA trusted in
# CurrentUser Root store, capture_addon.py present, agy.exe verified+placed.
set -u
CAP=H:/orca/scratch/agy-capture
MITM=D:/ProgramData/anaconda3/Scripts/mitmdump.exe
AGY="$LOCALAPPDATA/agy/bin/agy.exe"
PORT=8899
OUT="$CAP/agy-flows.jsonl"
: > "$OUT"

echo "[1] starting mitmdump on :$PORT (upstream: direct, proxy 7897 is down)"
"$MITM" -s "$CAP/capture_addon.py" --listen-port "$PORT" --set capture_out="$OUT" -q &
MPID=$!
sleep 3

# agy is a Go client: honour the proxy via env. agy also reads AGY_CA_CERT for a
# custom CA, so we point it at mitmproxy's CA directly (cleaner than the store).
export HTTPS_PROXY="http://127.0.0.1:$PORT" HTTP_PROXY="http://127.0.0.1:$PORT"
export GRPC_PROXY="http://127.0.0.1:$PORT"
export AGY_CA_CERT="C:/Users/洛神/.mitmproxy/mitmproxy-ca-cert.pem"

echo "[2] agy version:"; "$AGY" --version 2>&1 | head -2
echo
echo "[3] LOGIN: run the next command yourself in a terminal with ! prefix so the"
echo "    browser consent works, then come back. Env is set in THIS shell only, so"
echo "    launch agy from a shell that also has HTTPS_PROXY=http://127.0.0.1:$PORT :"
echo "      HTTPS_PROXY=http://127.0.0.1:$PORT \"$AGY\" acp --login   # or just: agy  (interactive login)"
echo
echo "[4] after login, send one short prompt and one long prompt (to trigger"
echo "    continuation / MAX_TOKENS), e.g.:  agy -p 'write a 2000-line python file'"
echo
echo "mitmdump pid=$MPID ; stop it with: kill $MPID ; flows -> $OUT"
