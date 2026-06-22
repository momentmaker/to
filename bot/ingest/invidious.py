"""Invidious-based YouTube ingestion — metadata + captions from a frontend.

Why: YouTube IP-blocks datacenter IPs on both the transcript endpoint
(youtube-transcript-api → FAIL_IP_BLOCKED) and, increasingly, the watch-page
HTML. Invidious instances expose /api/v1/videos/{id} (title + description +
caption tracks) fetched from THEIR IP, keyed by the same 11-char video id.

Strategy: for each API-enabled instance in order, GET the video JSON, pick a
caption track (English first, any language second), fetch + parse that track's
WebVTT to plain text. Return on the first instance that yields any usable
field. None if every instance fails — the YouTube merge in youtube.py then
falls back to whatever the direct path got.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Any

import httpx

log = logging.getLogger(__name__)

_TIMEOUT = 12.0
_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
# Caption languages to prefer, in order — mirrors youtube._TRANSCRIPT_LANGS.
_LANGS: tuple[str, ...] = ("en", "en-US", "en-GB")
_DESCRIPTION_MAX_CHARS = 2000
_CAPTION_MAX_CHARS = 500_000
_VTT_TAG_RE = re.compile(r"<[^>]+>")


@dataclass
class InvidiousContent:
    video_id: str
    title: str | None
    author: str | None
    description: str | None
    text: str                       # caption text, "" if none extracted
    language_code: str | None
    is_auto_generated: bool | None
    via: str                        # instance host that served it (diagnostics)


def _clean_str(value: object) -> str | None:
    """Coerce an instance-supplied field to a clean string or None. A hostile
    or buggy instance can return non-string JSON values; this keeps fetch()'s
    never-raise contract from breaking on `.strip()` of a non-str."""
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _vtt_to_text(vtt: str) -> str:
    """Flatten WebVTT to plain text: drop the header, cue timings, numeric
    cue indices, and inline tags; collapse consecutive duplicate lines that
    rolling auto-captions produce."""
    lines: list[str] = []
    for raw in vtt.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line == "WEBVTT" or line.startswith(("Kind:", "Language:", "NOTE")):
            continue
        if "-->" in line:
            continue
        if line.isdigit():
            continue
        line = _VTT_TAG_RE.sub("", line).strip()
        if line:
            lines.append(line)
    deduped: list[str] = []
    for line in lines:
        if not deduped or deduped[-1] != line:
            deduped.append(line)
    return " ".join(deduped).strip()


def _choose_caption(captions: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Pick a caption track: preferred English variants first, else the first
    track the video has."""
    if not captions:
        return None
    for lang in _LANGS:
        for cap in captions:
            if cap.get("languageCode") == lang:
                return cap
    return captions[0]


async def _fetch_video(
    instance: str, video_id: str, client: httpx.AsyncClient,
) -> dict[str, Any] | None:
    url = f"https://{instance}/api/v1/videos/{video_id}"
    try:
        resp = await client.get(
            url, headers={"User-Agent": _UA, "Accept": "application/json"},
            timeout=_TIMEOUT, follow_redirects=True,
        )
    except Exception as e:
        log.debug("invidious video fetch failed for %s: %s", url, e)
        return None
    if resp.status_code != 200:
        return None
    try:
        return resp.json()
    except Exception as e:
        log.debug("invidious bad JSON from %s: %s", url, e)
        return None


async def _fetch_caption(
    instance: str, caption_url: str, client: httpx.AsyncClient,
) -> str | None:
    if not caption_url:
        return None
    full = caption_url if caption_url.startswith(("https://", "http://")) else f"https://{instance}{caption_url}"
    try:
        resp = await client.get(
            full, headers={"User-Agent": _UA}, timeout=_TIMEOUT,
            follow_redirects=True,
        )
    except Exception as e:
        log.debug("invidious caption fetch failed for %s: %s", full, e)
        return None
    if resp.status_code != 200 or not resp.text:
        return None
    return resp.text[:_CAPTION_MAX_CHARS]


async def fetch(
    video_id: str,
    *,
    instances: list[str] | str,
    client: httpx.AsyncClient | None = None,
) -> InvidiousContent | None:
    """Fetch metadata + captions for a video id via Invidious.

    `instances` is a list of API-enabled Invidious hostnames (or a
    comma-separated string), tried in order. Returns on the first instance
    that yields any usable field (title / description / transcript). None if
    every instance fails or the list is empty.
    """
    if isinstance(instances, str):
        instances = [i.strip() for i in instances.split(",") if i.strip()]
    if not instances:
        return None

    owned = client is None
    if owned:
        client = httpx.AsyncClient(timeout=_TIMEOUT)
    try:
        for instance in instances:
            data = await _fetch_video(instance, video_id, client)
            if data is None:
                continue
            if not isinstance(data, dict):
                continue

            title = _clean_str(data.get("title"))
            author = _clean_str(data.get("author"))
            description = _clean_str(data.get("description"))
            if description and len(description) > _DESCRIPTION_MAX_CHARS:
                description = description[:_DESCRIPTION_MAX_CHARS].rsplit(" ", 1)[0] + "…"

            text, language_code, is_auto = "", None, None
            try:
                caption = _choose_caption(data.get("captions") or [])
                if caption is not None:
                    vtt = await _fetch_caption(instance, caption.get("url") or "", client)
                    if vtt:
                        parsed = _vtt_to_text(vtt)
                        if parsed:
                            text = parsed
                            language_code = caption.get("languageCode")
                            label = (caption.get("label") or "").lower()
                            is_auto = True if "auto-generated" in label else None
            except Exception as e:
                log.debug("invidious caption processing failed for %s: %s", instance, e)

            if not (title or author or description or text):
                continue

            return InvidiousContent(
                video_id=video_id, title=title, author=author,
                description=description, text=text,
                language_code=language_code, is_auto_generated=is_auto,
                via=instance,
            )
        return None
    finally:
        if owned:
            await client.aclose()
