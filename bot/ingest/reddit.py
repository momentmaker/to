"""Layered Reddit ingestion: reddit's own .json API -> redlib -> Exa.

Why: Reddit blocks scraping, but appending `.json` to any thread URL hits
Reddit's own read API — free, structured, reliable when the IP isn't gated.
When it is (403/429 on datacenter IPs), redlib instances are the alt-frontend
fallback, and Exa is the paid last resort.

First layer that yields a usable post (title or body) wins. None if all fail —
the router then degrades to a bare-URL capture.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

from bot.ingest import exa

log = logging.getLogger(__name__)

_TIMEOUT = 15.0
_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"

_OG_TITLE_RE = re.compile(
    r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)
_OG_DESC_RE = re.compile(
    r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)


def _clean_str(value: object) -> str | None:
    """Coerce an instance-supplied field to a clean string or None. A hostile
    or buggy instance can return non-string JSON values; this keeps fetch()'s
    never-raise contract from breaking on `.strip()` of a non-str."""
    if not isinstance(value, str):
        return None
    return value.strip() or None


@dataclass
class RedditContent:
    url: str
    title: str | None
    author: str | None
    text: str


def _unescape(text: str) -> str:
    for a, b in (("&quot;", '"'), ("&#39;", "'"), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">")):
        text = text.replace(a, b)
    return text


def _to_json_url(url: str) -> str:
    """Normalize any Reddit thread URL to www.reddit.com/<path>.json.
    The query string is intentionally dropped — the .json API ignores it."""
    p = urlparse(url)
    path = (p.path or "/").rstrip("/")
    return f"https://www.reddit.com{path}.json"


async def _fetch_reddit_json(
    url: str, client: httpx.AsyncClient,
) -> RedditContent | None:
    try:
        resp = await client.get(
            _to_json_url(url),
            headers={"User-Agent": _UA, "Accept": "application/json"},
            follow_redirects=True, timeout=_TIMEOUT,
        )
    except Exception as e:
        log.debug("reddit json fetch failed for %s: %s", url, e)
        return None
    if resp.status_code != 200:
        return None
    try:
        data = resp.json()
        post = data[0]["data"]["children"][0]["data"]
    except (ValueError, KeyError, IndexError, TypeError):
        return None
    if not isinstance(post, dict):
        return None
    title = _clean_str(post.get("title"))
    author = _clean_str(post.get("author"))
    text = _clean_str(post.get("selftext")) or ""
    if not (title or text):
        return None
    return RedditContent(url=url, title=title, author=author, text=text)


def _extract_redlib(html: str) -> tuple[str | None, str]:
    title = None
    m = _OG_TITLE_RE.search(html)
    if m:
        title = _unescape(m.group(1)).strip() or None
    text = ""
    m = _OG_DESC_RE.search(html)
    if m:
        text = _unescape(m.group(1)).strip()
    return title, text


async def _fetch_redlib(
    url: str, instances: list[str], client: httpx.AsyncClient,
) -> RedditContent | None:
    path = urlparse(url).path or "/"
    for instance in instances:
        redlib_url = f"https://{instance}{path}"
        try:
            resp = await client.get(
                redlib_url,
                headers={"User-Agent": _UA, "Accept": "text/html"},
                follow_redirects=True, timeout=_TIMEOUT,
            )
        except Exception as e:
            log.debug("redlib fetch failed for %s: %s", redlib_url, e)
            continue
        if resp.status_code != 200 or not resp.text:
            continue
        title, text = _extract_redlib(resp.text)
        if title or text:
            return RedditContent(url=url, title=title, author=None, text=text)
    return None


async def fetch(
    url: str,
    *,
    redlib_instances: list[str] | str,
    exa_api_key: str,
    client: httpx.AsyncClient | None = None,
) -> RedditContent | None:
    """Fetch a Reddit post via the layered fallback chain. Returns the first
    layer's success, or None if every layer fails."""
    if isinstance(redlib_instances, str):
        redlib_instances = [i.strip() for i in redlib_instances.split(",") if i.strip()]

    owned = client is None
    if owned:
        client = httpx.AsyncClient(timeout=_TIMEOUT)
    try:
        rc = await _fetch_reddit_json(url, client)
        if rc is not None:
            return rc

        rc = await _fetch_redlib(url, redlib_instances, client)
        if rc is not None:
            return rc

        if exa_api_key:
            ec = await exa.fetch_content(url, api_key=exa_api_key, client=client)
            if ec is not None:
                return RedditContent(
                    url=url, title=ec.title, author=ec.author, text=ec.text,
                )
        return None
    finally:
        if owned:
            await client.aclose()
