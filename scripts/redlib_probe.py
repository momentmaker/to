#!/usr/bin/env python3
"""Probe a list of redlib instances for a Reddit URL — find which one works.

Usage:
    python3 scripts/redlib_probe.py "https://reddit.com/r/foo/comments/1/bar"

Tries each instance, reports HTTP status, extracted post title (via og:title),
and latency. Pick the live ones and update REDLIB_INSTANCES.

This is the redlib counterpart to scripts/nitter_probe.py and
scripts/invidious_probe.py. redlib (the libreddit successor) renders Reddit
threads server-side; the bot's reddit.py uses it as the middle layer of
.json -> redlib -> Exa.
"""
from __future__ import annotations

import re
import sys
import time
from urllib.parse import urlparse

import httpx


# Community-maintained list, current as of mid-2026. redlib instances rotate;
# re-check https://github.com/redlib-org/redlib-instances when curating.
# Ordered by perceived reliability.
INSTANCES = [
    "redlib.catsarch.com",
    "redlib.perennialte.ch",
    "redlib.r4fo.com",
    "redlib.privacyredirect.com",
    "redlib.nadeko.net",
]

TIMEOUT = 8.0
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 to-commonplace-probe"


_OG_TITLE_RE = re.compile(
    r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)
_OG_DESC_RE = re.compile(
    r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)


def reddit_url_to_path(url: str) -> str | None:
    """Convert a reddit thread URL to its path (the part redlib serves)."""
    p = urlparse(url)
    host = (p.hostname or "").lower()
    if not (host == "reddit.com" or host.endswith(".reddit.com")):
        return None
    return p.path or "/"


def extract_title(html: str) -> str:
    """Pull the post title out of a redlib page via og:title (og:description
    as a fallback signal that the page rendered a real post)."""
    m = _OG_TITLE_RE.search(html) or _OG_DESC_RE.search(html)
    if not m:
        return ""
    text = m.group(1)
    for a, b in (("&quot;", '"'), ("&#39;", "'"), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">")):
        text = text.replace(a, b)
    return text.strip()


def probe(instance: str, path: str) -> dict:
    url = f"https://{instance}{path}"
    t0 = time.monotonic()
    try:
        resp = httpx.get(
            url, timeout=TIMEOUT,
            headers={"User-Agent": UA, "Accept": "text/html"},
            follow_redirects=True,
        )
        elapsed = int((time.monotonic() - t0) * 1000)
        title = extract_title(resp.text) if resp.status_code == 200 else ""
        return {
            "instance": instance, "status": resp.status_code,
            "elapsed_ms": elapsed, "content_len": len(resp.text), "title": title,
        }
    except Exception as e:
        return {
            "instance": instance, "status": 0,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "error": f"{type(e).__name__}: {e}",
        }


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python3 scripts/redlib_probe.py <reddit-thread-url>", file=sys.stderr)
        return 2
    path = reddit_url_to_path(sys.argv[1])
    if path is None:
        print(f"error: not a reddit.com URL: {sys.argv[1]}", file=sys.stderr)
        return 2
    print(f"probing path: {path}\n")
    winners = []
    for inst in INSTANCES:
        r = probe(inst, path)
        if r.get("status") == 200 and r.get("title"):
            preview = r["title"][:200].replace("\n", " ")
            print(f"✓ {inst:32s} 200  {r['elapsed_ms']:>5d}ms  {preview!r}")
            winners.append(inst)
        elif "error" in r:
            print(f"✗ {inst:32s} ERR  {r['elapsed_ms']:>5d}ms  {r['error']}")
        else:
            print(f"✗ {inst:32s} {r.get('status', 0)}  {r['elapsed_ms']:>5d}ms  "
                  f"len={r.get('content_len', 0)}  (no post title found)")

    print()
    if winners:
        print(f"WORKING INSTANCES: {', '.join(winners)}")
        print(f"→ set REDLIB_INSTANCES={','.join(winners)}")
        return 0
    print("No working redlib instance found. The instances may be down or the")
    print("thread inaccessible. reddit's own .json layer + Exa still run.")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
