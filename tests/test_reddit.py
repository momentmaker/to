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


@pytest.mark.asyncio
async def test_fetch_accepts_comma_separated_redlib_string():
    """redlib_instances may arrive as a comma-separated string (the form
    Settings surfaces it as). The .json layer is blocked so the redlib
    string path is exercised."""
    redlib_html = (
        '<meta property="og:title" content="Redlib Title">'
        '<meta property="og:description" content="redlib body">'
    )

    def _handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".json"):
            return httpx.Response(403)
        if request.url.host == "redlib.example":
            return httpx.Response(200, text=redlib_html)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances="redlib.example, redlib2.example",
            exa_api_key="", client=client,
        )
    assert out is not None
    assert out.title == "Redlib Title"
    assert out.text == "redlib body"


# ---- FIX #1 new tests -------------------------------------------------------

@pytest.mark.asyncio
async def test_fetch_never_raises_on_non_string_reddit_json_fields():
    """reddit .json with non-string title/selftext must not raise; falls through."""
    bad_json = [{"data": {"children": [{"data": {"title": 123, "selftext": ["x"]}}]}},
                {"data": {"children": []}}]
    def _handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".json"):
            return httpx.Response(200, json=bad_json)
        return httpx.Response(404)  # redlib down

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="", client=client,
        )
    assert out is None  # non-string fields unusable, redlib down, no exa -> None, no raise


@pytest.mark.asyncio
async def test_fetch_never_raises_on_non_dict_reddit_post():
    bad_json = [{"data": {"children": [{"data": "not-a-dict"}]}}, {"data": {"children": []}}]
    def _handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".json"):
            return httpx.Response(200, json=bad_json)
        return httpx.Response(404)

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        out = await reddit.fetch(
            "https://reddit.com/r/foo/comments/1/bar",
            redlib_instances=["redlib.example"], exa_api_key="", client=client,
        )
    assert out is None
