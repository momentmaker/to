# v2: a home for the owner's taste

**Date:** 2026-12-27
**Status:** Done. Released as v2.0.0 on 2026-12-27. Easier setup and the three senses follow in v2.1.0

## North star

The owner drops links. Agents read them to learn what the owner loves, and draw
on that in every project. Anything that does not help save a link or help an
agent read the collection goes.

## Why now

Eight months of real use, measured from the collection:

- 218 links. Everything else (voice, photos, PDFs, text notes) came to 19, the last in July.
- Tweets stopped in May, reflections in July. `/highlight` was never used.
- 608 of 754 AI tags were used once, so tags do not work as an index.
- Answers to "why?" shrank from about 18 words in April to 5 by November.
- When a page failed to load, the retry job gave the model only the URL and it
  invented quotes. Seven links are affected.
- Every link, title and why fits in about 9k tokens, so no search engine is needed.

## Decisions

| Decision | Reason |
|---|---|
| Send a link and nothing else is asked | Least friction. Words sent with a link, or as a reply, are kept as `why` |
| The AI guesses why, labeled `guess` | It sees the page, `taste.md`, and past saves with the owner's own words |
| `me.md` is the owner's to write, and outranks what the AI infers | The collection leans toward AI tools; the owner also loves things it barely shows yet |
| `taste.md` carries its own instructions, and the agent about to use it brings it up to date | Nothing to install, and nothing is rewritten that no one reads |
| Guesses are never fed back to the AI | Otherwise it would learn its own taste instead of the owner's |
| An unreadable page gets no guess | No invented content |
| The page text is stored, not a summary | Links rot; text lets later agents judge for themselves |
| One file per link in `links/`, one line per link in `index.md` | An agent reads the whole collection in one file |
| Cloudflare Worker, no database | The GitHub repo is the only copy and the only state |
| One provider, one model | One call per link, plus two postcards a week |

## Shape

- `src/index.ts`: webhook and schedule entry points, owner check
- `src/keep.ts`: save, add words, forget
- `src/look.ts`: a picture of the page, and its text once JavaScript has run
- `src/page.ts`: read an article or a Hacker News thread
- `src/links.ts`: file and index formats (pure)
- `src/github.ts`: read at a commit, write one atomic commit, retry if the branch moved
- `src/claude.ts`: guess and wander
- `src/wander.ts`: postcards
- `src/telegram.ts`: messages in and out
- `src/connect.ts`: the `/connect` page, which checks settings and points Telegram here
- `collection/taste.md`: the starter page, with how to check, use and update it
- `scripts/migrate.ts`: one-time move of v1 links into the v2 layout

**Save.** Read index and taste, read the page, guess, commit file and index line
together. A URL already in the index is never saved twice, which also makes
Telegram's retries harmless.

**Postcards.** Mondays and Thursdays: search outward from three random saves and send one find. The bot
checks that the find loads, is new, and names real saves. *Keep* saves it, *nah*
records it in `nah.md`.

## v2.1: senses

| Decision | Reason |
|---|---|
| Save a JPEG of each page, 1280 by 800, beside its link file | Taste is mostly about how things look, and pages disappear |
| No pictures of Hacker News, Reddit, X, GitHub or YouTube | Every page there has the site's own look |
| Drop the picture when the page answers with an error status | Bot walls would be saved as if they were the page |
| A picture is never required | A slow or blocked browser must not cost the owner a link |
| Thursday's postcard is an old save | Saves were forgotten, and nothing recorded that taste moves on |
| `(still)` and `(not anymore)` live in the index line | One place to look, and no new file |
| `fruit.md` is written by agents, following `taste.md` | Only the agent doing the work knows what a link turned into |

## Not now

Collisions, a "would I save this?" review tool, access from phone AI apps, and
embeddings. An agent with `taste.md` can already do the first two by hand.

## Rollout

`docs/upgrading-to-v2.md`. The v1 week folders in the collection are left as they are.
