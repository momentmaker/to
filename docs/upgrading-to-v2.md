# Upgrading to v2

v2 replaces the Python server with a Cloudflare Worker and moves your links into a simpler layout. Your old notes stay in their week folders, untouched. You keep the same Telegram bot and the same collection repo.

**What goes away:** the "why?" question, reflections, sparks, echoes, weekly digests, the fz.ax export, tweets, `/ask`, and saving voice notes, photos, PDFs or plain notes.

The old bot keeps working until step 4.

## 1. Fill in the settings

```
npm install
cp .dev.vars.example .dev.vars
```

Copy these from your old server's settings: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `GITHUB_REPO` and `GITHUB_BRANCH`. Make a new `TELEGRAM_WEBHOOK_SECRET` with `openssl rand -hex 32`.

Check that `GITHUB_BRANCH` matches your collection's real branch, and that `GITHUB_TOKEN` has not expired.

## 2. Turn off anything that writes to the collection

If you set up the daily Claude routine for sparks and echoes, turn it off from Claude Code with `/schedule`.

## 3. Deploy the Worker

```
npx wrangler login
npm run deploy
```

Note the address it prints. Nothing reaches it yet.

## 4. Copy the database and stop the old server

The database holds the page text of your old links, which was never saved to GitHub. Without it the move still works, but those links will have no text.

On the machine that runs the old bot, find its container with `docker ps`, then make a safe copy while it runs:

```
docker exec CONTAINER python -c "import sqlite3; sqlite3.connect('/data/to.db').backup(sqlite3.connect('/data/to-v1.db'))"
docker cp CONTAINER:/data/to-v1.db .
```

Bring `to-v1.db` to your computer, for example with `scp`. Then stop the app. Don't delete it or its storage yet.

Hold any new links until step 6. Telegram retries for a while, but it can give up.

## 5. Move your links

Do this before connecting the new bot, so your old links and new ones end up in one index.

```
git -C ~/path/to/your-collection pull
npm run migrate -- ~/path/to/your-collection ~/path/to/to-v1.db
```

Look over `index.md`, then commit and push:

```
cd ~/path/to/your-collection
git add index.md links
git commit -m "move links to v2"
git push
```

v1 sometimes made up titles and quotes for pages it could not read. The move drops those and names the link by its address.

## 6. Connect Telegram

```
npm run connect -- https://to.<your-subdomain>.workers.dev
```

Send a link. You should get a guess back within half a minute.

## 7. Try a postcard

In one terminal, run `npm run dev`. In another:

```
curl http://localhost:8787/__scheduled
```

A postcard arrives in Telegram within a few minutes.

## 8. Add your taste page

```
cp collection/taste.md ~/path/to/your-collection/
```

Ask any agent to read that file and bring it up to date. See [Use your taste](../README.md#use-your-taste).

## 9. Clean up

After a week without trouble, delete the old server and its storage, the alerts bot, and any OpenAI, Zyte, Exa or X keys you made for v1. Keep `to-v1.db`.

## Going back

Start the old server again. It takes the Telegram bot back when it starts. Links saved by v2 stay in `links/`, where v1 ignores them.
