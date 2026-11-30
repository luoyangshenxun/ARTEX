"""mitmproxy addon: capture Antigravity agy CLI fingerprint.

Records only the relevant flows (cloudcode-pa /v1internal:* and the Google OAuth
token/authorize endpoints), preserving request header ORDER and bodies, to a
JSONL file. Secrets (Authorization, refresh/access tokens, client_secret, code)
are redacted to a sha256 prefix so the capture is safe to keep.

Run:
  mitmdump -s capture_addon.py --listen-port 8899 --set capture_out=H:/orca/scratch/agy-capture/agy-flows.jsonl
"""
import json
import hashlib
from mitmproxy import http, ctx

TARGET_HOSTS = (
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.googleapis.com",
    "autopush-cloudcode-pa.googleapis.com",
    "oauth2.googleapis.com",
    "accounts.google.com",
    "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
    "antigravity-hub-auto-updater-974169037036.us-central1.run.app",
)
SECRET_HEADERS = {"authorization", "x-goog-api-key", "cookie", "set-cookie"}
SECRET_FORM = {"refresh_token", "access_token", "client_secret", "code", "code_verifier", "id_token", "assertion"}


def load(loader):
    loader.add_option("capture_out", str, "H:/orca/scratch/agy-capture/agy-flows.jsonl", "capture output path")


def _redact(val: str) -> str:
    if not val:
        return val
    return "sha256:" + hashlib.sha256(val.encode("utf-8", "replace")).hexdigest()[:16]


def _interesting(flow: http.HTTPFlow) -> bool:
    return any(h in flow.request.pretty_host for h in TARGET_HOSTS)


def response(flow: http.HTTPFlow):
    if not _interesting(flow):
        return
    req = flow.request
    headers = []
    for k, v in req.headers.items(multi=True):
        headers.append([k, _redact(v) if k.lower() in SECRET_HEADERS else v])

    body_text = None
    body_note = None
    try:
        raw = req.get_text(strict=False) or ""
    except Exception:
        raw = ""
    ctype = req.headers.get("content-type", "")
    if "application/json" in ctype and raw:
        try:
            obj = json.loads(raw)
            _scrub_json(obj)
            body_text = obj
        except Exception:
            body_note = "unparsed-json(%d bytes)" % len(raw)
    elif "x-www-form-urlencoded" in ctype:
        body_text = {k: (_redact(v) if k in SECRET_FORM else v) for k, v in req.urlencoded_form.items(multi=False)}
    elif raw:
        body_note = "%s (%d bytes)" % (ctype or "raw", len(raw))

    rec = {
        "ts": flow.request.timestamp_start,
        "method": req.method,
        "scheme": req.scheme,
        "host": req.pretty_host,
        "path": req.path,
        "http_version": req.http_version,
        "header_order": [h[0] for h in headers],
        "headers": headers,
        "request_body": body_text,
        "request_body_note": body_note,
        "status": flow.response.status_code if flow.response else None,
        "resp_content_type": flow.response.headers.get("content-type") if flow.response else None,
    }
    # For SSE/generate responses, keep the finishReason / continuationToken shape only (no content).
    if flow.response and ":streamGenerateContent" in req.path:
        rec["resp_sse_markers"] = _sse_markers(flow.response)
        try:
            rtext = flow.response.get_text(strict=False) or ""
        except Exception:
            rtext = ""
        if "continuationToken" in rtext or '"CONTINUATION"' in rtext or '"MAX_TOKENS"' in rtext:
            rec["resp_tail"] = rtext[-6000:]

    with open(ctx.options.capture_out, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    ctx.log.info("captured %s %s%s -> %s" % (req.method, req.pretty_host, req.path, rec["status"]))


def _scrub_json(obj):
    if isinstance(obj, dict):
        for k in list(obj.keys()):
            if k in ("access_token", "refresh_token", "id_token", "client_secret", "code", "serverCode"):
                obj[k] = _redact(str(obj[k]))
            else:
                _scrub_json(obj[k])
    elif isinstance(obj, list):
        for x in obj:
            _scrub_json(x)


def _sse_markers(resp) -> dict:
    try:
        text = resp.get_text(strict=False) or ""
    except Exception:
        return {}
    markers = {"has_continuationToken": "continuationToken" in text, "finishReasons": []}
    for fr in ("CONTINUATION", "MAX_TOKENS", "STOP", "SAFETY", "RECITATION"):
        if ('"%s"' % fr) in text:
            markers["finishReasons"].append(fr)
    markers["has_thoughtSignature"] = "thoughtSignature" in text
    markers["has_usageMetadata"] = "usageMetadata" in text
    return markers
