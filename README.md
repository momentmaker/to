# to

**A home for your taste.** Send links you love to a Telegram bot. Your AI agents read them to learn what you are drawn to, and make better things for you.

```
you   https://ride.nexttrain.london

bot   kept. ridealong — live London trains
      my guess: you watched london's trains crawl across the map in 3d
      and pictured japan's lines moving that way in jivx.
```

That is the whole job. No tags, no folders, no questions.

## How it works

**You send a link.** The bot reads the page, saves its text, and guesses why you kept it, based on what you have saved before.

**You add words only if you want to.** Type them next to the link, or reply to any message about it. Your words are saved as `why` and always count for more than a `guess`. Guesses are never shown to the AI again, so it learns your taste and not its own.

**It wanders for you.** On Mondays and Thursdays the bot follows your links somewhere new and sends one find, naming the saves that led there. Tap *keep* or *nah*. Both teach it.

**Your agents read it.** Everything lives in a private GitHub repo you own:

| File | What it holds |
|---|---|
| `me.md` | Optional. What you love and what you're done with, in your own words. You write it, and the AI never changes it |
| `taste.md` | One page on what you love, how you like things made, and what you turn away from. Rewritten when your collection changes |
| `index.md` | Every link on one line, with your why or the bot's guess |
| `links/` | One file per link, with the text of the page |
| `nah.md` | Finds you turned down |

There is no database. If you stop using the bot, you still have your collection.

If the bot can't read a page, it says so and makes no guess. X, Reddit and pages behind a login often can't be read; the link is still kept.

**Tell it directly.** If your links don't show the whole picture yet, add a `me.md` to your collection:

```
# Me

## What I love
- Japan
- meditation

## Done with
- my old side project
```

It counts more than anything the AI works out for itself, and it steers `taste.md` and the postcards.

## Commands

| Send | What happens |
|---|---|
| a link, or up to three at once | It is kept |
| words within an hour of a link | They are added to that link |
| a reply to any link | Your words are added to it |
| `/forget last`, or `/forget` as a reply | The link is removed. It stays in the repo's git history |

## Set it up

You need Node 24 or later, a [Cloudflare](https://dash.cloudflare.com/sign-up) account, and a [Claude API key](https://platform.claude.com). Moving from v1? Follow [Upgrading to v2](docs/upgrading-to-v2.md) instead.

1. **Make the bot.** Message [@BotFather](https://t.me/botfather), send `/newbot`, and copy the token. Get your numeric id from [@userinfobot](https://t.me/userinfobot). Open a chat with your new bot and press Start.
2. **Make the collection.** Create a **private** GitHub repo with a README. Then create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for that repo only, with *Contents: read and write*.
3. **Fill in the settings.**
   ```
   git clone https://github.com/momentmaker/to && cd to
   npm install
   cp .dev.vars.example .dev.vars
   ```
4. **Deploy, then connect Telegram** to the address the first command prints.
   ```
   npx wrangler login
   npm run deploy
   npm run connect -- https://to.<your-subdomain>.workers.dev
   ```
5. **Send it a link.**

Postcards and `taste.md` start once you have five links.

Set a monthly spending limit in the Claude Console. Each link costs one Claude call, and each wander costs a few more plus web searches. Change the days in `wrangler.jsonc`, or the model in `src/claude.ts`. The default, Claude Opus 5.6, requires 30-day data retention on your Claude account.

Cloudflare's free plan allows 10 ms of computing per request, which very large pages can exceed. If links go missing without a reply, check the Worker's logs or move to the paid plan.

## Give it to your agents

Clone your collection, then install the skill for Claude Code:

```
mkdir -p ~/.claude/skills/taste
sed "s|COLLECTION_PATH|$HOME/path/to/your-collection|g" skills/taste/SKILL.md > ~/.claude/skills/taste/SKILL.md
```

Then ask in any project: "use my taste for this landing page" or "what have I saved that would help here?" Other agents can use the same file as plain instructions.

## Work on it

```
npm test
npm run typecheck
npm run dev
```

With `npm run dev` running, `curl http://localhost:8787/__scheduled` sends a real postcard, using the settings in `.dev.vars`.

MIT licensed.
