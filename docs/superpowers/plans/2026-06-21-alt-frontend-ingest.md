# Alt-frontend Ingest Layers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add alternative-frontend ingest layers — Invidious for YouTube (per-field merge), a layered `old.reddit .json → redlib → Exa` path for Reddit, and an `xcancel.com`-led Nitter list for X — so captures survive datacenter-IP bot-blocking.

**Architecture:** Each source gets a handler that owns its API shape and follows the existing `nitter.py` contract: try sources in order, first success wins, return content-or-`None`, never raise into the router. YouTube runs Invidious as a fourth parallel source and merges field-by-field with provenance. No generic converter.

**Tech Stack:** Python 3, `httpx` (async), `pytest` + `pytest-asyncio`. Tests use `httpx.MockTransport` and `monkeypatch`/`patch` — mirror `tests/test_youtube.py` and `tests/test_nitter.py`.

## Global Constraints

- **No new dependencies.** Everything parses with `httpx` + stdlib (`json`, `re`, `urllib.parse`). Do not add packages to `bot/requirements.txt`.
- **Router invariant:** handlers return content-or-`None` and never raise into `scrape_url`. `None` → bare-URL capture with a diagnostic `error`.
- **Instance lists** are comma-separated strings, tried in order, accepted as either `list[str]` or `str` (split on `,`, strip, drop empties) — mirror `nitter.fetch_tweet`.
- **Caption/transcript language preference:** `("en", "en-US", "en-GB")` first, then any available — mirror `youtube._TRANSCRIPT_LANGS`.
- **All test commands run from repo root with the `.venv` active.** Run: `source .venv/bin/activate.fish` (fish shell) once per session.
- **Instance-list defaults rot.** The concrete hostnames in Tasks 3, 5, 6 are best-effort "live as of 2026-06"; they are config, overridable via env without redeploy.

---

### Task 1: Invidious handler

**Files:**
- Create: `bot/ingest/invidious.py`
- Test: `tests/test_invidious.py`

**Interfaces:**
- Consumes: nothing from other tasks. `httpx.AsyncClient` injectable for tests.
- Produces:
  - `@dataclass InvidiousContent` with fields: `video_id: str`, `title: str | None`, `author: str | None`, `description: str | None`, `text: str`, `language_code: str | None`, `is_auto_generated: bool | None`, `via: str`.
  - `async def fetch(video_id: str, *, instances: list[str] | str, client: httpx.AsyncClient | None = None) -> InvidiousContent | None`
  - `def _vtt_to_text(vtt: str) -> str`
  - `def _choose_caption(captions: list[dict]) -> dict | None`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_invidious.py`:

```python
"""Tests for bot.ingest.invidious: VTT parsing, caption selection, the
videos+captions fetch, instance rotation, and graceful degradation."""

from __future__ import annotations

import httpx
import pytest

from bot.ingest import invidious


# ---- _vtt_to_text ---------------------------------------------------------

def test_vtt_to_text_strips_headers_and_timings():
    vtt = (
        "WEBVTT\n"
        "Kind: captions\n"
        "Language: en\n"
        "\n"
        "00:00:00.000 --> 00:00:02.000\n"
        "we're no strangers to love\n"
        "\n"
        "00:00:02.000 --> 00:00:04.000\n"
        "you know the rules and so do i\n"
    )
    assert invidious._vtt_to_text(vtt) == (
        "we're no strangers to love you know the rules and so do i"
    )


def test_vtt_to_text_strips_inline_tags_and_dedups_rolling_lines():
    vtt = (
        "WEBVTT\n\n"
        "00:00:00.000 --> 00:00:02.000\n"
        "<c>hello</c> world\n\n"
        "00:00:02.000 --> 00:00:04.000\n"
        "hello world\n"   # rolling caption repeats the line
    )
    assert invidious._vtt_to_text(vtt) == "hello world"


def test_vtt_to_text_drops_numeric_cue_indices():
    vtt = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nreal line\n"
    assert invidious._vtt_to_text(vtt) == "real line"


# ---- _choose_caption ------------------------------------------------------

def test_choose_caption_prefers_english():
    caps = [
        {"label": "Spanish", "languageCode": "es", "url": "/es"},
        {"label": "English", "languageCode": "en", "url": "/en"},
    ]
    assert invidious._choose_caption(caps)["languageCode"] == "en"


def test_choose_caption_falls_back_to_first_when_no_english():
    caps = [{"label": "Japanese", "languageCode": "ja", "url": "/ja"}]
    assert invidious._choose_caption(caps)["languageCode"] == "ja"


def test_choose_caption_returns_none_when_empty():
    assert invidious._choose_caption([]) is None


# ---- fetch (integration) --------------------------------------------------

_VIDEO_JSON = {
    "title": "Never Gonna Give You Up",
    "author": "Rick Astley",
    "description": "The classic music video.",
    "captions": [
        {"label": "English", "languageCode": "en",
         "url": "/api/v1/captions/dQw4w9WgXcQ?label=English"},
    ],
}
_CAPTION_VTT = (
    "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nwe're no strangers to love\n"
)


@pytest.mark.asyncio
async def test_fetch_happy_path_returns_metadata_and_transcript():
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "/api/v1/videos/" in u:
            return httpx.Response(200, json=_VIDEO_JSON)
        if "/api/v1/captions/" in u:
            return httpx.Response(200, text=_CAPTION_VTT)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.title == "Never Gonna Give You Up"
    assert out.author == "Rick Astley"
    assert out.description == "The classic music video."
    assert "strangers to love" in out.text
    assert out.language_code == "en"
    assert out.via == "inv.example"


@pytest.mark.asyncio
async def test_fetch_returns_metadata_when_caption_fetch_fails():
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "/api/v1/videos/" in u:
            return httpx.Response(200, json=_VIDEO_JSON)
        return httpx.Response(500)  # caption endpoint down

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.title == "Never Gonna Give You Up"
    assert out.text == ""
    assert out.language_code is None


@pytest.mark.asyncio
async def test_fetch_rotates_to_next_instance_when_first_down():
    seen: list[str] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        seen.append(host)
        if host == "inv.down":
            raise httpx.ConnectError("refused")
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json=_VIDEO_JSON)
        return httpx.Response(200, text=_CAPTION_VTT)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.down", "inv.up"], client=client,
        )
    assert out is not None
    assert out.via == "inv.up"
    assert "inv.down" in seen and "inv.up" in seen


@pytest.mark.asyncio
async def test_fetch_returns_none_when_all_instances_fail():
    def _handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.a", "inv.b"], client=client,
        )
    assert out is None


@pytest.mark.asyncio
async def test_fetch_returns_none_for_empty_instance_list():
    out = await invidious.fetch("dQw4w9WgXcQ", instances="")
    assert out is None


@pytest.mark.asyncio
async def test_fetch_accepts_comma_separated_string():
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json=_VIDEO_JSON)
        return httpx.Response(200, text=_CAPTION_VTT)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances="inv.a, inv.b", client=client,
        )
    assert out is not None
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_invidious.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'bot.ingest.invidious'`

- [ ] **Step 3: Write the implementation**

Create `bot/ingest/invidious.py`:

```python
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

import httpx

log = logging.getLogger(__name__)

_TIMEOUT = 12.0
_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
# Caption languages to prefer, in order — mirrors youtube._TRANSCRIPT_LANGS.
_LANGS: tuple[str, ...] = ("en", "en-US", "en-GB")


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
        line = re.sub(r"<[^>]+>", "", line).strip()
        if line:
            lines.append(line)
    deduped: list[str] = []
    for line in lines:
        if not deduped or deduped[-1] != line:
            deduped.append(line)
    return " ".join(deduped).strip()


def _choose_caption(captions: list[dict]) -> dict | None:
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
) -> dict | None:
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
    except Exception:
        return None


async def _fetch_caption(
    instance: str, caption_url: str, client: httpx.AsyncClient,
) -> str | None:
    if not caption_url:
        return None
    full = caption_url if caption_url.startswith("http") else f"https://{instance}{caption_url}"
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
    return resp.text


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

            title = (data.get("title") or "").strip() or None
            author = (data.get("author") or "").strip() or None
            description = (data.get("description") or "").strip() or None

            text, language_code, is_auto = "", None, None
            caption = _choose_caption(data.get("captions") or [])
            if caption is not None:
                vtt = await _fetch_caption(instance, caption.get("url") or "", client)
                if vtt:
                    parsed = _vtt_to_text(vtt)
                    if parsed:
                        text = parsed
                        language_code = caption.get("languageCode")
                        is_auto = "auto-generated" in (caption.get("label") or "").lower()

            if not (title or description or text):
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_invidious.py -v`
Expected: PASS (all tests green)

- [ ] **Step 5: Commit**

```bash
git add bot/ingest/invidious.py tests/test_invidious.py
git commit -m "feat(ingest): Invidious handler for YouTube metadata + captions

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: YouTube per-field merge

**Files:**
- Modify: `bot/ingest/youtube.py` (the `YouTubeContent` dataclass + `fetch()`)
- Test: `tests/test_youtube.py` (add a merge test class; existing tests must stay green)

**Interfaces:**
- Consumes: `invidious.fetch(video_id, *, instances, client) -> InvidiousContent | None` from Task 1.
- Produces:
  - `YouTubeContent` gains `sources: dict[str, str]` (default empty), recording which source supplied each surfaced field (`"title"`, `"description"`, `"transcript"` → `"youtube"` | `"invidious"`).
  - `youtube.fetch` signature becomes `async def fetch(url, *, instances: list[str] | str = "", client=None) -> YouTubeContent | None`.

- [ ] **Step 1: Write the failing merge tests**

Append to `tests/test_youtube.py`:

```python
# ---- Invidious per-field merge -------------------------------------------

_INV_VIDEO_JSON = {
    "title": "Inv Title",
    "author": "Inv Author",
    "description": "Inv description body.",
    "captions": [
        {"label": "English", "languageCode": "en",
         "url": "/api/v1/captions/dQw4w9WgXcQ?label=English"},
    ],
}
_INV_CAPTION_VTT = (
    "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\ninvidious transcript line\n"
)


@pytest.mark.asyncio
async def test_merge_uses_invidious_transcript_when_youtube_ip_blocked(monkeypatch):
    """YouTube transcript IP-blocked, but Invidious supplies it → no error,
    transcript present, provenance records invidious."""
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "oembed" in u:
            return httpx.Response(200, json={"title": "YT Title", "author_name": "YT Author"})
        if "/watch" in u:
            return httpx.Response(200, text=_WATCH_HTML)
        if "/api/v1/videos/" in u:
            return httpx.Response(200, json=_INV_VIDEO_JSON)
        if "/api/v1/captions/" in u:
            return httpx.Response(200, text=_INV_CAPTION_VTT)
        return httpx.Response(404)

    from youtube_transcript_api import IpBlocked
    class _FakeApi:
        def __init__(self): pass
        def fetch(self, vid, languages): raise IpBlocked(vid)
    monkeypatch.setattr("youtube_transcript_api.YouTubeTranscriptApi", _FakeApi)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await youtube.fetch(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.title == "YT Title"          # YouTube wins (present)
    assert "invidious transcript line" in out.text
    assert out.transcript_error is None     # Invidious filled the gap
    assert out.sources["transcript"] == "invidious"
    assert out.sources["title"] == "youtube"


@pytest.mark.asyncio
async def test_merge_uses_invidious_description_when_youtube_missing(monkeypatch):
    """Watch-page description blocked, oEmbed down — Invidious supplies title
    + description; YouTube supplies the transcript."""
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "oembed" in u:
            return httpx.Response(500)
        if "/watch" in u:
            return httpx.Response(429)       # description blocked
        if "/api/v1/videos/" in u:
            return httpx.Response(200, json=_INV_VIDEO_JSON)
        if "/api/v1/captions/" in u:
            return httpx.Response(200, text=_INV_CAPTION_VTT)
        return httpx.Response(404)

    class _FakeApi:
        def __init__(self): pass
        def fetch(self, vid, languages):
            return _fake_fetched([_fake_snippet("youtube transcript")])
    monkeypatch.setattr("youtube_transcript_api.YouTubeTranscriptApi", _FakeApi)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await youtube.fetch(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.title == "Inv Title"
    assert out.description == "Inv description body."
    assert out.sources["description"] == "invidious"
    assert "youtube transcript" in out.text
    assert out.sources["transcript"] == "youtube"


@pytest.mark.asyncio
async def test_merge_both_sources_dead_preserves_classified_error(monkeypatch):
    """YouTube transcript IP-blocked AND Invidious down → transcript empty,
    classified error preserved (matches pre-merge behaviour)."""
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "oembed" in u:
            return httpx.Response(200, json={"title": "YT Title", "author_name": "a"})
        if "/watch" in u:
            return httpx.Response(200, text=_WATCH_HTML)
        return httpx.Response(500)   # invidious endpoints all fail

    from youtube_transcript_api import IpBlocked
    class _FakeApi:
        def __init__(self): pass
        def fetch(self, vid, languages): raise IpBlocked(vid)
    monkeypatch.setattr("youtube_transcript_api.YouTubeTranscriptApi", _FakeApi)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await youtube.fetch(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.text == ""
    assert out.transcript_error == youtube.FAIL_IP_BLOCKED
    assert "transcript" not in out.sources
```

- [ ] **Step 2: Run the new tests to verify they fail**

Run: `pytest tests/test_youtube.py -k merge -v`
Expected: FAIL — `youtube.fetch()` has no `instances` kwarg / `YouTubeContent` has no `sources`.

- [ ] **Step 3: Add `sources` to the dataclass and `field` import**

In `bot/ingest/youtube.py`, change the import line:

```python
from dataclasses import dataclass
```

to:

```python
from dataclasses import dataclass, field
```

Add the `sources` field at the end of `YouTubeContent` (after `transcript_error`):

```python
    transcript_error: str | None   # FAIL_* string when the transcript part failed
    sources: dict[str, str] = field(default_factory=dict)  # field -> "youtube"|"invidious"
```

- [ ] **Step 4: Add the Invidious import**

In `bot/ingest/youtube.py`, after the existing `import httpx` line, add:

```python
from bot.ingest import invidious
```

- [ ] **Step 5: Rewrite `fetch()` to merge**

Replace the entire `async def fetch(...)` body (from the signature through the final `finally`) with:

```python
async def fetch(
    url: str,
    *,
    instances: list[str] | str = "",
    client: httpx.AsyncClient | None = None,
) -> YouTubeContent | None:
    """Best-effort fetch of a YouTube URL's metadata + captions, merging the
    direct path (oEmbed + watch scrape + youtube-transcript-api) with an
    Invidious fallback per field.

    Returns None only when the URL isn't a YouTube URL at all. Otherwise
    returns a YouTubeContent populated with the best of both sources, with
    `sources` recording which source supplied each surfaced field.
    `transcript_error` carries the direct path's classified failure only when
    NEITHER source produced a transcript.
    """
    video_id = extract_video_id(url)
    if video_id is None:
        return None

    owned = client is None
    if owned:
        client = httpx.AsyncClient(timeout=_OEMBED_TIMEOUT)
    try:
        oembed_task = _fetch_oembed(url, client)
        description_task = _fetch_description(video_id, client)
        transcript_task = asyncio.to_thread(_fetch_transcript_sync, video_id)
        invidious_task = invidious.fetch(video_id, instances=instances, client=client)

        (yt_title, yt_author), yt_description, transcript, inv = await asyncio.gather(
            oembed_task, description_task, transcript_task, invidious_task,
        )

        if isinstance(transcript, str):
            yt_text, yt_lang, yt_auto, transcript_reason = "", None, None, transcript
        else:
            yt_text, yt_lang, yt_auto, transcript_reason = (
                transcript[0], transcript[1], transcript[2], None,
            )

        inv_title = inv.title if inv else None
        inv_author = inv.author if inv else None
        inv_description = inv.description if inv else None
        inv_text = inv.text if inv else ""

        sources: dict[str, str] = {}

        title = yt_title or inv_title
        if yt_title:
            sources["title"] = "youtube"
        elif inv_title:
            sources["title"] = "invidious"

        author = yt_author or inv_author

        description = yt_description or inv_description
        if yt_description:
            sources["description"] = "youtube"
        elif inv_description:
            sources["description"] = "invidious"

        if yt_text:
            text, language_code, is_auto = yt_text, yt_lang, yt_auto
            sources["transcript"] = "youtube"
            transcript_error = None
        elif inv_text:
            text, language_code, is_auto = inv_text, inv.language_code, inv.is_auto_generated
            sources["transcript"] = "invidious"
            transcript_error = None
        else:
            text, language_code, is_auto = "", None, None
            transcript_error = transcript_reason

        return YouTubeContent(
            url=url, video_id=video_id,
            title=title, author=author, description=description,
            text=text, language_code=language_code, is_auto_generated=is_auto,
            transcript_error=transcript_error, sources=sources,
        )
    finally:
        if owned:
            await client.aclose()
```

- [ ] **Step 6: Run the full YouTube suite (new + existing must pass)**

Run: `pytest tests/test_youtube.py -v`
Expected: PASS — the three new merge tests AND every pre-existing test (existing ones call `fetch(url, client=...)` with `instances=""`, so Invidious is a no-op and behaviour is unchanged).

- [ ] **Step 7: Commit**

```bash
git add bot/ingest/youtube.py tests/test_youtube.py
git commit -m "feat(ingest): merge Invidious into YouTube fetch per-field

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: YouTube config + router wiring

**Files:**
- Modify: `bot/config.py` (add `INVIDIOUS_INSTANCES`)
- Modify: `.env.example` (document it)
- Modify: `bot/ingest/router.py` (pass instances; copy `sources` to payload)
- Test: `tests/test_youtube.py` (router integration assertion for `sources`)

**Interfaces:**
- Consumes: `youtube.fetch(url, *, instances, client)` and `YouTubeContent.sources` from Task 2; `Settings.INVIDIOUS_INSTANCES`.
- Produces: YouTube payload now includes `"sources": yt.sources`.

- [ ] **Step 1: Write the failing router test**

Append to `tests/test_youtube.py`:

```python
@pytest.mark.asyncio
async def test_scrape_url_youtube_payload_carries_sources():
    from bot.config import Settings
    from bot.ingest.router import scrape_url
    fake = youtube.YouTubeContent(
        url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        video_id="dQw4w9WgXcQ",
        title="T", author="A", description="D",
        text="transcript", language_code="en", is_auto_generated=False,
        transcript_error=None,
        sources={"title": "youtube", "transcript": "invidious"},
    )
    settings = Settings(
        TELEGRAM_BOT_TOKEN="x", TELEGRAM_OWNER_ID=1, DOB="1990-01-01",
        ANTHROPIC_API_KEY="k",
    )
    with patch("bot.ingest.router.youtube.fetch", AsyncMock(return_value=fake)) as m:
        result = await scrape_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ", settings=settings,
        )
    # The router must forward the configured instances to youtube.fetch.
    assert m.await_args.kwargs["instances"] == settings.INVIDIOUS_INSTANCES
    assert result.payload["sources"] == {"title": "youtube", "transcript": "invidious"}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pytest tests/test_youtube.py::test_scrape_url_youtube_payload_carries_sources -v`
Expected: FAIL — `youtube.fetch` is awaited with no `instances` kwarg and payload lacks `"sources"`.

- [ ] **Step 3: Add the config setting**

In `bot/config.py`, immediately after the `EXA_API_KEY: str = ""` line (line 41) — i.e. above the comment block that precedes `NITTER_INSTANCES`, so that comment stays attached to its field — add:

```python
    # YouTube URLs also try Invidious (alt frontend) in parallel with the
    # direct path; whichever returns each field wins. Must be API-enabled
    # instances (many disable /api/v1). Comma-separated, tried in order.
    # Probe-verify with scripts/invidious_probe.py when captures go thin.
    INVIDIOUS_INSTANCES: str = "inv.nadeko.net,invidious.nerdvpn.de,iv.melmac.space"
```

- [ ] **Step 4: Document it in `.env.example`**

In `.env.example`, immediately above the existing `NITTER_INSTANCES=` line, add:

```bash
# API-enabled Invidious instances for YouTube fallback (comma-separated, tried in order)
INVIDIOUS_INSTANCES=inv.nadeko.net,invidious.nerdvpn.de,iv.melmac.space
```

- [ ] **Step 5: Wire the router**

In `bot/ingest/router.py`, in the `if kind == "youtube":` branch, change:

```python
        yt = await youtube.fetch(url)
```

to:

```python
        yt = await youtube.fetch(url, instances=settings.INVIDIOUS_INSTANCES)
```

In the same branch's `UrlScrapeResult(...)` payload dict, add a `"sources"` key after `"transcript_error": yt.transcript_error,`:

```python
                "transcript_error": yt.transcript_error,
                "sources": yt.sources,
```

- [ ] **Step 6: Run the YouTube suite**

Run: `pytest tests/test_youtube.py -v`
Expected: PASS — including the new sources test. Existing router tests still pass (they construct `YouTubeContent` without `sources`, which defaults to `{}`, and don't assert payload-key absence).

- [ ] **Step 7: Commit**

```bash
git add bot/config.py .env.example bot/ingest/router.py tests/test_youtube.py
git commit -m "feat(ingest): wire Invidious instances + source provenance into YouTube route

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: Reddit layered handler

**Files:**
- Create: `bot/ingest/reddit.py`
- Test: `tests/test_reddit.py`

**Interfaces:**
- Consumes: `exa.fetch_content(url, *, api_key, client) -> ExaContent | None` (existing, `bot/ingest/exa.py`).
- Produces:
  - `@dataclass RedditContent` with fields: `url: str`, `title: str | None`, `author: str | None`, `text: str`.
  - `async def fetch(url: str, *, redlib_instances: list[str] | str, exa_api_key: str, client: httpx.AsyncClient | None = None) -> RedditContent | None`
  - `def _to_json_url(url: str) -> str`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_reddit.py`:

```python
"""Tests for bot.ingest.reddit: the layered .json -> redlib -> exa fetch."""

from __future__ import annotations

import httpx
import pytest

from bot.ingest import reddit


# ---- _to_json_url ---------------------------------------------------------

def test_to_json_url_appends_json_and_normalizes_host():
    assert reddit._to_json_url("https://old.reddit.com/r/foo/comments/1/bar/") == (
        "https://www.reddit.com/r/foo/comments/1/bar.json"
    )


def test_to_json_url_drops_query():
    assert reddit._to_json_url("https://www.reddit.com/r/foo/comments/1/bar?utm=x") == (
        "https://www.reddit.com/r/foo/comments/1/bar.json"
    )


# ---- layer 1: reddit .json ------------------------------------------------

_REDDIT_JSON = [
    {"data": {"children": [{"data": {
        "title": "A Reddit Post",
        "author": "spez",
        "selftext": "the body of the post",
    }}]}},
    {"data": {"children": []}},
]


@pytest.mark.asyncio
async def test_fetch_uses_reddit_json_first():
    def _handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".json"):
            return httpx.Response(200, json=_REDDIT_JSON)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="K", client=client,
        )
    assert out is not None
    assert out.title == "A Reddit Post"
    assert out.author == "spez"
    assert out.text == "the body of the post"


@pytest.mark.asyncio
async def test_fetch_falls_back_to_redlib_when_json_blocked():
    redlib_html = (
        '<meta property="og:title" content="Redlib Post Title">'
        '<meta property="og:description" content="redlib post body">'
    )

    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if u.endswith(".json"):
            return httpx.Response(403)            # reddit blocks the IP
        if request.url.host == "redlib.example":
            return httpx.Response(200, text=redlib_html)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="", client=client,
        )
    assert out is not None
    assert out.title == "Redlib Post Title"
    assert out.text == "redlib post body"


@pytest.mark.asyncio
async def test_fetch_falls_back_to_exa_when_json_and_redlib_fail():
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if u.endswith(".json"):
            return httpx.Response(403)
        if request.url.host == "redlib.example":
            return httpx.Response(502)
        if "api.exa.ai" in u:
            return httpx.Response(200, json={"results": [{
                "url": "https://reddit.com/r/foo", "title": "Exa Title",
                "author": "u", "text": "exa extracted body",
            }]})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="K", client=client,
        )
    assert out is not None
    assert out.title == "Exa Title"
    assert out.text == "exa extracted body"


@pytest.mark.asyncio
async def test_fetch_returns_none_when_all_layers_fail():
    def _handler(request: httpx.Request) -> httpx.Response:
        u = str(request.url)
        if "api.exa.ai" in u:
            return httpx.Response(200, json={"results": []})
        return httpx.Response(500)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="K", client=client,
        )
    assert out is None


@pytest.mark.asyncio
async def test_fetch_skips_exa_when_no_key():
    exa_called = {"hit": False}

    def _handler(request: httpx.Request) -> httpx.Response:
        if "api.exa.ai" in str(request.url):
            exa_called["hit"] = True
            return httpx.Response(200, json={"results": [{"text": "x"}]})
        return httpx.Response(500)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="", client=client,
        )
    assert out is None
    assert exa_called["hit"] is False
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_reddit.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'bot.ingest.reddit'`

- [ ] **Step 3: Write the implementation**

Create `bot/ingest/reddit.py`:

```python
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
    """Normalize any Reddit thread URL to www.reddit.com/<path>.json."""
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
    title = (post.get("title") or "").strip() or None
    author = (post.get("author") or "").strip() or None
    text = (post.get("selftext") or "").strip()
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_reddit.py -v`
Expected: PASS (all tests green)

- [ ] **Step 5: Commit**

```bash
git add bot/ingest/reddit.py tests/test_reddit.py
git commit -m "feat(ingest): layered Reddit handler (.json -> redlib -> Exa)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 5: Reddit config + router wiring

**Files:**
- Modify: `bot/config.py` (add `REDLIB_INSTANCES`)
- Modify: `.env.example` (document it)
- Modify: `bot/ingest/router.py` (replace the inline Exa-for-Reddit branch with `reddit.fetch`; drop the now-unused `exa` import)
- Test: `tests/test_ingest_scrapers.py` (rewrite the two Reddit router tests)

**Interfaces:**
- Consumes: `reddit.fetch(url, *, redlib_instances, exa_api_key, client) -> RedditContent | None` from Task 4; `Settings.REDLIB_INSTANCES`.
- Produces: the `reddit` route now uses the layered handler. Reddit payload shape (`title`/`author`/`text`) is unchanged.

- [ ] **Step 1: Rewrite the failing Reddit router tests**

In `tests/test_ingest_scrapers.py`, replace `test_scrape_url_routes_reddit_via_exa` and `test_scrape_url_reddit_without_exa_key_returns_error` with:

```python
@pytest.mark.asyncio
async def test_scrape_url_routes_reddit_via_handler():
    from bot.ingest import reddit as reddit_mod
    fake = reddit_mod.RedditContent(
        url="https://reddit.com/r/foo", title="t", author="u", text="body",
    )
    with patch(
        "bot.ingest.router.reddit.fetch", AsyncMock(return_value=fake),
    ) as m:
        result = await scrape_url(
            "https://reddit.com/r/foo", settings=_settings(EXA_API_KEY="K"),
        )
    m.assert_awaited_once()
    assert result.source == "reddit"
    assert result.content.startswith("t\n\nbody")
    assert result.payload == {"title": "t", "author": "u", "text": "body"}


@pytest.mark.asyncio
async def test_scrape_url_reddit_degrades_when_all_layers_fail():
    with patch("bot.ingest.router.reddit.fetch", AsyncMock(return_value=None)):
        result = await scrape_url("https://reddit.com/r/foo", settings=_settings())
    assert result.source == "reddit"
    assert result.content == "https://reddit.com/r/foo"
    assert result.error is not None
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pytest tests/test_ingest_scrapers.py -k reddit -v`
Expected: FAIL — `bot.ingest.router.reddit` does not exist yet.

- [ ] **Step 3: Add the config setting**

In `bot/config.py`, immediately below the `INVIDIOUS_INSTANCES` line added in Task 3, add:

```python
    # redlib instances for the Reddit fallback (.json -> redlib -> Exa).
    # Comma-separated, tried in order. These rot like Nitter — re-curate
    # when reddit captures start degrading to bare URLs.
    REDLIB_INSTANCES: str = "redlib.catsarch.com,safereddit.com,redlib.perennialte.ch"
```

- [ ] **Step 4: Document it in `.env.example`**

In `.env.example`, immediately below the `INVIDIOUS_INSTANCES=` line added in Task 3, add:

```bash
# redlib instances for the Reddit fallback chain (comma-separated, tried in order)
REDLIB_INSTANCES=redlib.catsarch.com,safereddit.com,redlib.perennialte.ch
```

- [ ] **Step 5: Rewire the router**

In `bot/ingest/router.py`, update the import line:

```python
from bot.ingest import exa, generic, hn, nitter, youtube, zyte
```

to (drop `exa`, add `reddit` — `exa` is now only used inside `reddit.py`):

```python
from bot.ingest import generic, hn, nitter, reddit, youtube, zyte
```

Replace the entire `if kind == "reddit":` branch with:

```python
    if kind == "reddit":
        rc = await reddit.fetch(
            url,
            redlib_instances=settings.REDLIB_INSTANCES,
            exa_api_key=settings.EXA_API_KEY,
        )
        if rc is None:
            return UrlScrapeResult(
                source="reddit", payload={}, content=url,
                error=(
                    "reddit fetch failed (.json, redlib, and exa all failed). "
                    "paste the post text as a regular message if you want the content."
                ),
            )
        return UrlScrapeResult(
            source="reddit",
            payload={"title": rc.title, "author": rc.author, "text": rc.text},
            content=((rc.title + "\n\n" + rc.text).rstrip() if rc.title else rc.text),
        )
```

- [ ] **Step 6: Run the scraper suite**

Run: `pytest tests/test_ingest_scrapers.py -v`
Expected: PASS — the two rewritten Reddit tests pass; the X/Nitter and HN tests are untouched and still pass. (No remaining test references `bot.ingest.router.exa`.)

- [ ] **Step 7: Run the whole ingest test set to confirm no cross-file breakage**

Run: `pytest tests/test_ingest_scrapers.py tests/test_ingest_router_and_urls.py tests/test_reddit.py tests/test_youtube.py tests/test_invidious.py tests/test_nitter.py -v`
Expected: PASS (all)

- [ ] **Step 8: Commit**

```bash
git add bot/config.py .env.example bot/ingest/router.py tests/test_ingest_scrapers.py
git commit -m "feat(ingest): route Reddit through layered handler, drop inline Exa branch

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 6: Refresh the Nitter instance list

**Files:**
- Modify: `bot/config.py` (`NITTER_INSTANCES` default)
- Modify: `.env.example` (`NITTER_INSTANCES`)

**Interfaces:**
- Consumes: nothing new. `nitter.fetch_tweet` already iterates the list.
- Produces: `xcancel.com`-led default.

No test change — `NITTER_INSTANCES` is config consumed by the already-tested `nitter.fetch_tweet` loop, and `test_nitter.py` injects its own instances. This is a config-only deliverable; verification is the full suite staying green.

- [ ] **Step 1: Update the config default**

In `bot/config.py`, change:

```python
    NITTER_INSTANCES: str = "nitter.tiekoetter.com,nitter.cz,nitter.net,nitter.privacydev.net"
```

to:

```python
    NITTER_INSTANCES: str = "xcancel.com,nitter.tiekoetter.com,nitter.net,nitter.privacydev.net"
```

- [ ] **Step 2: Update `.env.example`**

In `.env.example`, change:

```bash
NITTER_INSTANCES=nitter.tiekoetter.com,nitter.cz,nitter.net,nitter.privacydev.net
```

to:

```bash
NITTER_INSTANCES=xcancel.com,nitter.tiekoetter.com,nitter.net,nitter.privacydev.net
```

- [ ] **Step 3: Run the full test suite**

Run: `pytest -q`
Expected: PASS (whole suite green)

- [ ] **Step 4: Commit**

```bash
git add bot/config.py .env.example
git commit -m "chore(ingest): lead Nitter instance list with xcancel.com

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 7: Invidious probe script

**Files:**
- Create: `scripts/invidious_probe.py`

**Interfaces:**
- Consumes: nothing from the bot package — standalone CLI mirroring `scripts/nitter_probe.py`.
- Produces: a CLI that reports which Invidious instances serve a given video id with API + captions.

This is a maintenance tool, not library code — no unit test. Verification is a manual smoke run.

- [ ] **Step 1: Write the script**

Create `scripts/invidious_probe.py`:

```python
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
    "invidious.nerdvpn.de",
    "iv.melmac.space",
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
```

- [ ] **Step 2: Smoke-test it**

Run: `python3 scripts/invidious_probe.py dQw4w9WgXcQ`
Expected: a table of instances with ✓/✗ and a "WORKING INSTANCES" line (exact instances depend on what's live; a non-crashing run with sensible output is the pass).

- [ ] **Step 3: Commit**

```bash
git add scripts/invidious_probe.py
git commit -m "chore(scripts): invidious_probe to find live API-enabled instances

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Final verification

- [ ] **Run the full suite:** `pytest -q` → all green.
- [ ] **Update the README** if it documents ingest sources (the X-captures section referenced in `exa.py`): note that Reddit now uses `.json`/redlib/Exa and YouTube uses Invidious as a per-field fallback. (Optional — only if a relevant README section exists.)
