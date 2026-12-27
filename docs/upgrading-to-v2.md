# Upgrading to v2

v2 replaces the Python server with a Cloudflare Worker and moves your links into a simpler layout. Your old notes stay in their week folders, untouched. You keep the same Telegram bot and the same collection repo.

**What goes away:** the "why?" question, reflections, sparks, echoes, weekly digests, the fz.ax export, tweets, `/ask`, and saving voice notes, photos, PDFs or plain notes.

The old bot keeps working until step 4. Prefer to hand this over? Your coding agent can do it with you: see [Ask your agent](../README.md#ask-your-agent).

## 1. Fill in the settings

Your collection must be a **private** repo, because the move adds the text of web pages to it. You also need Node 24.2 or later and a clone of this repo.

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

## 4. Copy the database, then stop the old server

The database holds the page text of your old links, which was never saved to GitHub. Without it the move still works, but those links will have no text.

**Hold any new links from here until step 6.** A link sent after the copy is made would be missing its page text, and one sent while the bot is stopped could be lost.

Open a terminal **inside the old bot's container**. In Coolify, that's the app's Terminal tab. On your own Docker host, run `docker exec -it CONTAINER bash`. On Fly, run `fly ssh console`.

Make a safe copy while the bot runs. It prints how many captures it holds:

```
python -c "import os,sqlite3; b=sqlite3.connect('/tmp/to-v1.db'); sqlite3.connect(os.environ.get('SQLITE_PATH','/data/to.db')).backup(b); print(b.execute('select count(*) from captures').fetchone()[0], 'captures,', os.path.getsize('/tmp/to-v1.db')//1024, 'KB')"
```

Then have the bot send you the file in Telegram. This works up to 50 MB:

```
python -c "import os,httpx; r=httpx.post('https://api.telegram.org/bot'+os.environ['TELEGRAM_BOT_TOKEN']+'/sendDocument', data={'chat_id':os.environ['TELEGRAM_OWNER_ID']}, files={'document':open('/tmp/to-v1.db','rb')}, timeout=300); print('sent' if r.json().get('ok') else r.text)"
```

Save `to-v1.db` to your computer, and check it's there, because the copy on the server disappears when the bot stops. **Then stop the app.** Don't delete it or its storage yet.

If your host redeploys when this repo changes, turn that off. v2 has no Dockerfile.

## 5. Move your links

Do this before connecting the new bot, so your old links and new ones end up in one index.

```
git -C ~/path/to/your-collection pull
npm run migrate -- ~/path/to/your-collection ~/Downloads/to-v1.db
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

It checks your settings, adds a starter `taste.md`, and takes the bot over from the old server. If a setting is wrong, it says which and leaves Telegram alone. The bot then greets you.

Send it a link. You should get a guess back within half a minute.

## 7. Write your first taste page

Pull your collection, then ask any agent to read its `taste.md` and bring it up to date. See [Use your taste](../README.md#use-your-taste).

Postcards arrive on Mondays and Thursdays. Links you moved have no pictures; new ones will. To try a postcard now, run `npm run dev`, then `curl http://localhost:8787/__scheduled` in another terminal.

## 8. Clean up

After a week without trouble, delete the old server and its storage, the alerts bot, and any OpenAI, Zyte, Exa or X keys you made for v1. Keep `to-v1.db`, and keep the Telegram, Claude and GitHub keys: v2 uses the same ones.

## Going back

Start the old server again. It takes the Telegram bot back when it starts. Links saved by v2 stay in `links/`, where v1 ignores them.
