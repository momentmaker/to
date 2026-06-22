# Alt-frontend ingest layers

**Date:** 2026-06-21
**Status:** Approved — ready for implementation plan

## Problem

The primary sites we scrape increasingly gate datacenter IPs with bot detection.
The sharpest pain is YouTube: `youtube.py`'s transcript path
(`youtube-transcript-api`) returns `FAIL_IP_BLOCKED` on VPS IPs, and the
watch-page description scrape hits YouTube's consumer HTML, which is also
getting gated. We already solved the equivalent problem for X by routing through
an alternative frontend (Nitter) in `bot/ingest/nitter.py`. This work extends
that proven pattern to two more sources.

## Approach

Per-source handlers, each owning its own API shape, all following the same
contract `nitter.py` established: **try sources in order, first success wins,
degrade to a bare-URL capture on total failure, never raise into the router.**

This is deliberately *not* a generic "auto-convert any URL" transformer. Each
alternative frontend has a different API shape (Invidious JSON ≠ Nitter HTML ≠
redlib HTML ≠ reddit `.json`), so the shared element is the *pattern*, not a
single transform.

No new dependencies — `httpx` is already present, and every new path parses
with httpx + stdlib (JSON, plus a trivial VTT→text regex for captions).

## Scope

In scope:
1. **YouTube → Invidious** (new handler + per-field merge into `youtube.py`)
2. **Reddit → old.reddit `.json` → redlib → Exa** (new handler)
3. **X → refresh Nitter instance list** (config only, lead with `xcancel.com`)

Out of scope (YAGNI):
- Generic auto-converter.
- Instagram (Bibliogram discontinued 2023 — no working frontend) and TikTok
  (ProxiTok flaky). Defer until they're actually captured often.
- Ripping out working paths — we **add layers**, never replace.
- A shared instance-pool helper. The per-source fetch/extract logic differs
  enough that abstracting now is premature. Revisit only if the loops prove
  identical after implementation.

## Components

| File | Change | Responsibility |
|---|---|---|
| `bot/ingest/invidious.py` | new | Fetch a video's metadata + captions via Invidious. |
| `bot/ingest/youtube.py` | changed | Add Invidious as a parallel source; per-field merge with provenance. |
| `bot/ingest/reddit.py` | new | Layered Reddit fetch: `.json` → redlib → Exa. |
| `bot/ingest/router.py` | changed | Reddit branch calls `reddit.fetch()`; YouTube payload carries provenance. |
| `bot/config.py` | changed | Add `INVIDIOUS_INSTANCES`, `REDLIB_INSTANCES`; update `NITTER_INSTANCES` default. |
| `.env.example` | changed | Document the new instance-list vars. |
| `scripts/invidious_probe.py` | new | Curation tool — report which Invidious instances have the API enabled and aren't YT-blocked. |

## Detail: `bot/ingest/invidious.py`

```
fetch(video_id, *, instances, client=None) -> InvidiousContent | None
```

`InvidiousContent` mirrors the fields `youtube.py` already merges:
`video_id, title, author, description, text, language_code, is_auto_generated`.

For each instance in `instances` (curated to API-enabled hosts), in order:
1. `GET https://{instance}/api/v1/videos/{video_id}` → JSON with
   `title`, `author`, `description`, and a `captions: [{label, languageCode, url}]`
   list.
2. Choose a caption track: prefer `en`/`en-US`/`en-GB` (mirroring
   `_TRANSCRIPT_LANGS` in `youtube.py`), else fall back to the first available —
   same any-language behavior the current transcript path has.
3. `GET https://{instance}{caption.url}` → WebVTT; strip cue timings/indices to
   plain text with a small regex.
4. Return on first instance that yields at least metadata. `None` only if every
   instance fails (down, API disabled, YT-blocked, or no captions *and* no
   metadata).

Best-effort throughout: a failed caption fetch still returns metadata; a failed
metadata fetch moves to the next instance. Never raises to the caller.

## Detail: YouTube per-field merge (`youtube.py`)

`fetch()` keeps its three current parallel tasks (oEmbed, watch-page
description, transcript-api) and adds a fourth: `invidious.fetch(video_id, ...)`.
After `gather`, merge field-by-field, current-source-wins-then-Invidious:

```
title       = current.title       or inv.title
author      = current.author      or inv.author
description = current.description  or inv.description
text        = current.text        or inv.text      # transcript
```

Provenance: a new `sources: dict[str, str]` on `YouTubeContent` records which
source supplied each surfaced field (e.g. `{"transcript": "invidious",
"description": "youtube"}`). The router copies this into the payload so a stored
`.md` self-explains six months later.

`transcript_error` semantics change: it surfaces only when **both** the current
transcript path *and* Invidious fail to produce captions. If Invidious supplies
the transcript, there is no error.

Cost note: Invidious is called even when YouTube succeeds. Wall-clock is
unchanged (parallel); it adds one instance's worth of requests per capture.
Acceptable at this bot's volume.

## Detail: Reddit layered fallback (`bot/ingest/reddit.py`)

```
fetch(url, *, redlib_instances, exa_api_key, client=None) -> RedditContent | None
```

`RedditContent` carries `title`, `author`, `text` — the same fields the router's
reddit payload builds today. Layers, first success wins:

1. **reddit `.json`** — `GET https://www.reddit.com/{path}.json` with a real
   User-Agent (reddit rejects empty/default UAs). Parse `[0].data.children[0].data`
   for `title`, `author`, and `selftext` (→ `text`). For a link post with empty
   `selftext`, `text` is empty and content degrades to the title — no comment
   scraping. On `403`/`429`/blocked, fall through.
2. **redlib** — iterate `redlib_instances`, fetch the thread HTML, extract
   `og:title` + post body. *This is the layer most prone to rot* — redlib
   instances churn like Nitter and need periodic re-curation.
3. **Exa** — existing `exa.fetch_content(url, api_key=...)` when `EXA_API_KEY`
   is set.

`None` only if all configured layers fail → router degrades to bare-URL capture
with a diagnostic error, exactly as today.

The router's current inline Exa-for-Reddit block moves into this handler,
matching how `hn` / `youtube` / `nitter` are already structured as their own
modules.

## Detail: X / Nitter

Config only. `NITTER_INSTANCES` default leads with `xcancel.com` (a surviving
public Nitter instance) followed by other survivors. The `fetch_tweet` loop in
`nitter.py` already handles ordered fallback — no code change.

## Config additions (`bot/config.py`, `.env.example`)

- `INVIDIOUS_INSTANCES: str` — comma-separated, API-enabled hosts, e.g.
  `inv.nadeko.net,...`. Tried in order.
- `REDLIB_INSTANCES: str` — comma-separated redlib hosts. Tried in order.
- `NITTER_INSTANCES` — default updated to lead with `xcancel.com`.

All follow the existing comma-separated-string convention and the "survives an
instance going down without a redeploy" docstring style already on
`NITTER_INSTANCES`.

## Error handling

Every handler preserves the router's invariant: returns content-or-`None`, never
raises. `None` → `UrlScrapeResult` with `error` set and `content` falling back to
the URL. The YouTube merge degrades *per field* — a capture keeps whatever any
source produced.

## Testing

Mirror `tests/test_youtube.py` and `tests/test_nitter.py` (mocked httpx):

- **invidious.py:** JSON metadata parse; caption VTT→text parse; language
  preference (en first, any-language fallback); caption-fetch failure still
  returns metadata; all-instances-fail → `None`.
- **youtube.py merge matrix:** YT-up/Inv-down; YT-down/Inv-up; both-up
  (provenance correct); both-down (`transcript_error` surfaces); partial
  (YT metadata + Invidious transcript).
- **reddit.py:** `.json` parse; `.json` blocked → redlib; redlib fail → Exa;
  all fail → `None`.
- **router.py:** Reddit routes through the new handler; YouTube payload carries
  `sources`.

## Maintenance reality

Alternative frontends die — this is the cost of the approach, not a bug in it.
The mitigations are the ones already in the codebase: ordered instance lists
configurable without redeploy, a paid fallback (Zyte/Exa) where applicable, and
probe scripts (`scripts/invidious_probe.py`, existing `scripts/nitter_probe.py`)
to find live instances when a list goes stale.
