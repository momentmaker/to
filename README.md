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

**You send a link.** The bot reads the page, saves its text and a picture of it, and guesses why you kept it, based on what you have saved before.

**You add words only if you want to.** Type them next to the link, or reply to any message about it. Your words are saved as `why` and always count for more than a `guess`. Guesses are never shown to the AI again, so it learns your taste and not its own.

**It wanders for you.** On Mondays the bot follows your links somewhere new and sends one find, naming the saves that led there. Tap *keep* or *nah*. Both teach it.

**It brings back old friends.** On Thursdays it returns something you saved long ago that rhymes with what you're into now. Tap *still* or *not anymore*, because taste changes.

**Your agents read it.** Everything lives in a private GitHub repo you own:

| File | What it holds |
|---|---|
| `me.md` | Optional. What you love and what you're done with, in your own words. You write it, and the AI never changes it |
| `taste.md` | One page on what you love, how you like things made, and what you turn away from. Your agents write it and keep it current |
| `index.md` | Every link on one line, with your why or the bot's guess |
| `links/` | One file per link, with the text of the page, and a picture of it beside it |
| `nah.md` | Finds you turned down |
| `fruit.md` | Links that grew into something you made. Your agents add to it |

There is no database. If you stop using the bot, you still have your collection.

If the bot can't read a page, it says so and makes no guess. X, Reddit and pages behind a login often can't be read; the link is still kept.

It takes no pictures of Hacker News, Reddit, X, GitHub or YouTube, where every page has the site's own look. For a Hacker News link, it takes one of the article. Change the list in `src/look.ts`.

**Tell it directly.** If your links don't show the whole picture yet, add a `me.md` to your collection:

```
# Me

## What I love
- Japan
- meditation

## Done with
- my old side project
```

It counts more than anything an AI works out for itself, and it steers `taste.md` and the postcards.

## Commands

| Send | What happens |
|---|---|
| a link, or up to three at once | It is kept |
| words within an hour of a link | They are added to that link |
| a reply to any link | Your words are added to it |
| `/forget last`, or `/forget` as a reply | The link is removed. It stays in the repo's git history |

## Set it up

Three ways, same result. Moving from v1? The first way handles that too, or follow [Upgrading to v2](docs/upgrading-to-v2.md).

### Ask your agent

Paste this into Claude Code or any coding agent:

> Set up `to` for me by following https://github.com/momentmaker/to/blob/main/docs/agent-setup.md

It does the typing. You create the accounts and put your keys in a file it is told never to read.

### In your browser

1. **Make the bot.** Message [@BotFather](https://t.me/botfather), send `/newbot`, and copy the token. Open your new bot and press Start. Get your numeric id from [@userinfobot](https://t.me/userinfobot).
2. **Make the collection.** Create a [private repo](https://github.com/new?name=taste&visibility=private) and tick *Add a README*. Then create a [token](https://github.com/settings/personal-access-tokens/new?name=to&description=Saves+links+to+my+collection&expires_in=366&contents=write), choosing *Only select repositories* and that repo.
3. **Get a [Claude API key](https://platform.claude.com),** and set a monthly spending limit while you're there.
4. **Deploy.** The page asks for each setting. Make up a long `TELEGRAM_WEBHOOK_SECRET` from letters and numbers, and keep it for the next step.

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/momentmaker/to)
5. **Connect.** Open your Worker's address with `/connect` at the end, like `https://to.you.workers.dev/connect`, and paste the secret. It checks everything and tells you if a setting is wrong.
6. **Send your bot a link.**

Cloudflare puts a copy of this repo in your GitHub account and redeploys whenever the copy changes.

### From a terminal

Do steps 1 to 3 above. Then, with Node 24.2 or later:

```
git clone https://github.com/momentmaker/to && cd to
npm install
cp .dev.vars.example .dev.vars        # fill this in
npx wrangler login
npm run deploy
npm run connect -- https://to.<your-subdomain>.workers.dev
```

### Good to know

- Postcards start once you have five links.
- Each link costs one Claude call. Each wander costs a few more, plus web searches.
- The model is Claude Opus 5.6, which requires 30-day data retention on your Claude account. Change it in `src/claude.ts`. Change the postcard days in `wrangler.jsonc`, and which of them is for old friends in `src/wander.ts`.
- GitHub tokens expire. If saving starts to fail after a long time, make a new one.
- Pictures use Cloudflare's Browser Run. The free plan includes 10 minutes a day and one picture every 10 seconds, so a few links sent at once may go without.
- Cloudflare's free plan allows 10 ms of computing per request, which very large pages can exceed. If links go missing without a reply, check the Worker's logs or move to the paid plan.

## Use your taste

There is nothing to install. Connecting the bot adds a starter `taste.md` to your collection. Clone the collection next to your projects, then point your agent at it from any of them:

> Read ~/path/to/your-collection/taste.md and use my taste for this page.

`taste.md` explains itself. It tells the agent how to check whether the page is out of date, how to update it from your links first, and how to use it well. It is only rewritten when an agent is about to use it and has 10 or more new links to learn from.

## Work on it

```
npm test
npm run typecheck
npm run dev
```

With `npm run dev` running, `curl http://localhost:8787/__scheduled` sends a real postcard, using the settings in `.dev.vars`.

MIT licensed.
