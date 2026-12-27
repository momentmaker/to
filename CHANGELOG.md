# Changelog

## 2.1.0

### New

- **Eyes.** Each link is saved with a picture of the page. Agents can see what you loved, and the bot's guesses look too. Pages that need JavaScript can now be read.
- **Old friends.** On Thursdays, the postcard is something you saved long ago that rhymes with now. Tap *still* or *not anymore*. What you've moved on from no longer steers anything.
- **Fruit.** `taste.md` asks your agents to note in `fruit.md` when a link grows into something you made. It counts more than any other link.
- Set it up from your browser: a Deploy to Cloudflare button, then a `/connect` page on your Worker. No terminal needed.
- Set it up with your coding agent: point it at `docs/agent-setup.md`.
- Connecting checks your GitHub, Claude and Telegram settings first, and says which one is wrong.
- Connecting adds a starter `taste.md` to a collection that has none.

### Coming from 2.0

Redeploy, then update your collection's `taste.md`: replace step 3 at the top, and everything below the line, with the text from `collection/taste.md`. Your four sections stay as they are.

### Better

- `npm run deploy` names any setting you haven't filled in.
- The upgrade guide works from a terminal inside the old container, which is all some hosts offer.

## 2.0.0

`to` is now one thing: a home for your taste that your AI agents can read.

### New

- Send a link and you're done. The bot guesses why you kept it, and your own words replace the guess whenever you add them.
- Page text is saved with each link, so it outlives the page.
- `taste.md`, one page on what you love. Point any agent at it: the page tells the agent how to check it is current, update it, and use it. Nothing to install.
- `me.md`, where you tell your agents what you love and what you're done with. It counts most, and the AI never edits it.
- Postcards: twice a week, one find from the web that grew out of your saves. Keep it or say nah.
- Runs on a Cloudflare Worker. No server, no database, 7 settings instead of 47.

### Fixed

- The bot no longer makes up titles and quotes for pages it couldn't read.

### Removed

- The Python server, SQLite database and Docker setup
- The "why?" question, `/highlight`, reflections, sparks and echoes
- Weekly digests and the fz.ax export
- Posting to X
- `/ask`
- Voice notes, photos, PDFs and plain text notes
- Special readers for YouTube, Reddit and X
- OpenAI support, tags and the alerts bot

See [Upgrading to v2](docs/upgrading-to-v2.md). v1 ends at commit `40a6474`.
