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


@pytest.mark.asyncio
async def test_fetch_returns_content_for_author_only_response():
    """A video response with only an author (no title/description/captions)
    is still a usable capture — author is a declared field."""
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={"author": "Some Channel", "captions": []})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.example"], client=client,
        )
    assert out is not None
    assert out.author == "Some Channel"
    assert out.title is None
    assert out.text == ""


@pytest.mark.asyncio
async def test_fetch_survives_malformed_captions_field_keeping_metadata():
    """A captions field of the wrong shape must not lose the title or raise."""
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={"title": "T", "captions": {"oops": 1}})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is not None
    assert out.title == "T"
    assert out.text == ""


@pytest.mark.asyncio
async def test_fetch_skips_instance_returning_non_dict_json():
    """A JSON array body must skip the instance, not raise."""
    def _handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        if host == "inv.array":
            return httpx.Response(200, json=["not", "a", "dict"])
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={"title": "Good", "captions": []})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch(
            "dQw4w9WgXcQ", instances=["inv.array", "inv.good"], client=client,
        )
    assert out is not None
    assert out.title == "Good"
    assert out.via == "inv.good"


# ---- FIX #1 / #2 / #5 new tests ------------------------------------------

@pytest.mark.asyncio
async def test_fetch_never_raises_on_non_string_metadata():
    """A hostile/buggy instance returning non-string scalars must not raise;
    non-string fields coerce to None."""
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={
                "title": 123, "author": ["x"], "description": {"a": 1}, "captions": [],
            })
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is None  # all fields unusable -> instance skipped -> None


@pytest.mark.asyncio
async def test_fetch_keeps_valid_fields_when_others_non_string():
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={"title": 123, "description": "real description", "captions": []})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is not None
    assert out.title is None
    assert out.description == "real description"


@pytest.mark.asyncio
async def test_fetch_truncates_long_description():
    long_desc = "word " * 1000  # ~5000 chars
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={"title": "T", "description": long_desc, "captions": []})
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is not None
    assert len(out.description) <= invidious._DESCRIPTION_MAX_CHARS + 1
    assert out.description.endswith("…")


def test_is_auto_generated_label_detection():
    """auto-generated label -> True; plain language label -> None (unknown)."""
    auto = {"label": "English (auto-generated)", "languageCode": "en", "url": "/c"}
    manual = {"label": "English", "languageCode": "en", "url": "/c"}
    assert invidious._choose_caption([auto]) is auto
    assert invidious._choose_caption([manual]) is manual


@pytest.mark.asyncio
async def test_fetch_is_auto_true_for_auto_generated_label():
    """Caption labeled 'English (auto-generated)' → is_auto_generated is True."""
    vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello\n"
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={
                "title": "T",
                "captions": [{"label": "English (auto-generated)", "languageCode": "en",
                               "url": "/api/v1/captions/x"}],
            })
        if "/api/v1/captions/" in str(request.url):
            return httpx.Response(200, text=vtt)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is not None
    assert out.is_auto_generated is True


@pytest.mark.asyncio
async def test_fetch_is_auto_none_for_plain_language_label():
    """Caption labeled 'English' (no auto-generated token) → is_auto_generated is None."""
    vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello\n"
    def _handler(request: httpx.Request) -> httpx.Response:
        if "/api/v1/videos/" in str(request.url):
            return httpx.Response(200, json={
                "title": "T",
                "captions": [{"label": "English", "languageCode": "en",
                               "url": "/api/v1/captions/x"}],
            })
        if "/api/v1/captions/" in str(request.url):
            return httpx.Response(200, text=vtt)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await invidious.fetch("dQw4w9WgXcQ", instances=["inv.example"], client=client)
    assert out is not None
    assert out.is_auto_generated is None
