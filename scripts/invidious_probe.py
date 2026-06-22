#!/usr/bin/env python3
"""Probe a list of Invidious instances for a YouTube video — find which work.

Usage:
    python3 scripts/invidious_probe.py "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    python3 scripts/invidious_probe.py dQw4w9WgXcQ

Tries each instance, reports HTTP status, whether the /api/v1 is enabled,
whether captions are present, and latency. Pick the live ones and update
INVIDIOUS_INSTANCES.
"""
from __future__ import annotations

import re
import sys
import time
from urllib.parse import parse_qs, urlparse

import httpx

# Community-maintained, API-enabled candidates. Instances rotate in and out
# as YouTube blocks them — re-probe and re-order by reliability.
INSTANCES = [
    "inv.nadeko.net",
    "inv.thepixora.com",
    "invidious.nerdvpn.de",
    "invidious.privacyredirect.com",
    "yewtu.be",
]

TIMEOUT = 8.0
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 to-commonplace-probe"
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


def extract_video_id(arg: str) -> str | None:
    if _VIDEO_ID_RE.match(arg):
        return arg
    p = urlparse(arg)
    host = (p.hostname or "").lower()
    if host == "youtu.be":
        candidate = (p.path or "").lstrip("/").split("/", 1)[0]
        return candidate if _VIDEO_ID_RE.match(candidate) else None
    if host in ("youtube.com", "www.youtube.com", "m.youtube.com"):
        v = (parse_qs(p.query or "").get("v") or [""])[0]
        if _VIDEO_ID_RE.match(v):
            return v
        for prefix in ("/shorts/", "/embed/", "/live/", "/v/"):
            if (p.path or "").startswith(prefix):
                candidate = p.path[len(prefix):].split("/", 1)[0]
                return candidate if _VIDEO_ID_RE.match(candidate) else None
    return None


def probe(instance: str, video_id: str) -> dict:
    url = f"https://{instance}/api/v1/videos/{video_id}"
    t0 = time.monotonic()
    try:
        resp = httpx.get(
            url, timeout=TIMEOUT,
            headers={"User-Agent": UA, "Accept": "application/json"},
            follow_redirects=True,
        )
        elapsed = int((time.monotonic() - t0) * 1000)
        if resp.status_code != 200:
            return {"instance": instance, "status": resp.status_code, "elapsed_ms": elapsed}
        try:
            data = resp.json()
        except Exception:
            return {"instance": instance, "status": resp.status_code,
                    "elapsed_ms": elapsed, "error": "non-JSON (API disabled?)"}
        return {
            "instance": instance, "status": 200, "elapsed_ms": elapsed,
            "title": data.get("title"),
            "has_description": bool((data.get("description") or "").strip()),
            "captions": len(data.get("captions") or []),
        }
    except Exception as e:
        return {"instance": instance, "status": 0,
                "elapsed_ms": int((time.monotonic() - t0) * 1000),
                "error": f"{type(e).__name__}: {e}"}


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python3 scripts/invidious_probe.py <youtube-url-or-id>", file=sys.stderr)
        return 2
    video_id = extract_video_id(sys.argv[1])
    if video_id is None:
        print(f"error: could not extract a video id from: {sys.argv[1]}", file=sys.stderr)
        return 2
    print(f"probing video id: {video_id}\n")
    winners = []
    for inst in INSTANCES:
        r = probe(inst, video_id)
        if r.get("status") == 200 and "title" in r:
            print(f"✓ {inst:32s} {r['elapsed_ms']:>5d}ms  "
                  f"captions={r['captions']}  desc={r['has_description']}  {r['title']!r}")
            winners.append(inst)
        elif "error" in r:
            print(f"✗ {inst:32s} {r['elapsed_ms']:>5d}ms  {r['error']}")
        else:
            print(f"✗ {inst:32s} {r['elapsed_ms']:>5d}ms  status={r['status']}")

    print()
    if winners:
        print(f"WORKING INSTANCES: {', '.join(winners)}")
        print(f"→ set INVIDIOUS_INSTANCES={','.join(winners)}")
        return 0
    print("No working Invidious instance found. YouTube may have blocked them all,")
    print("or this video isn't accessible. The direct YouTube path still runs.")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
