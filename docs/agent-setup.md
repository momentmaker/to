# Set up `to` for someone

You are a coding agent, and a person asked you to set this up. Do the work yourself and hand them only what needs their accounts. It takes a few minutes of their time.

`to` is a Telegram bot on a Cloudflare Worker. They send it links, and it saves them to a private GitHub repo, their **collection**, so agents like you can learn their taste.

## Rules

- **Never handle their secrets.** Don't ask for keys in chat. Don't open, print or search `.dev.vars`. They type keys into that file themselves, and the commands below tell you if something is missing.
- **Ask before each of these:** creating the collection repo, deploying, connecting Telegram, stopping an old server, and pushing to the collection.
- **The collection must be private.** It holds personal notes and the text of web pages.
- If a step fails twice, show them the exact error instead of trying variations.

## 1. Ask two questions

1. Are you new to `to`, or moving from v1, the Python version that ran on your own server?
2. Which GitHub account should hold the collection, and what should it be called? Suggest `taste`. If they are moving from v1, use the repo they already have.

If they are moving from v1, read [Upgrading to v2](upgrading-to-v2.md) now. Its steps 2, 4 and 5 fit into this guide where noted.

## 2. Check the machine

```
node --version
git --version
gh auth status
```

You need Node 24.2 or later. If `gh` is missing or signed out, ask them to install it and run `gh auth login`. It also lets you clone and push to a private repo.

```
git clone https://github.com/momentmaker/to && cd to
npm install
cp .dev.vars.example .dev.vars
npx wrangler whoami
```

If they are not signed in to Cloudflare, ask them to run `npx wrangler login`. If `whoami` lists more than one account, ask which to use and set `CLOUDFLARE_ACCOUNT_ID` to its id for the commands below. If the account is new, ask them to open **Workers & Pages** in the Cloudflare dashboard once, which sets up its `workers.dev` address.

## 3. Get the collection ready

Work outside the `to` folder, and remember where the clone is.

**New:** once they agree, create it:

```
gh repo create OWNER/NAME --private --add-readme --clone
```

**Moving from v1:** clone the repo they have, or find their clone and pull it. Then check it:

```
gh repo view OWNER/NAME --json visibility,defaultBranchRef
```

If it is public, stop and tell them. It is about to receive page text and personal notes, so it must be made private first. Note the branch name for the next step. Then do step 2 of the upgrade guide, so nothing else writes to the collection during the move.

## 4. Fill in the settings

Fill in the three that are not theirs to find. Put in the real repo and branch first.

```
node -e 'const fs=require("fs"),f=".dev.vars",set=(s,k,v)=>s.replace(new RegExp("^"+k+"=.*$","m"),k+"="+v);let s=fs.readFileSync(f,"utf8");s=set(s,"GITHUB_REPO","OWNER/NAME");s=set(s,"GITHUB_BRANCH","main");s=set(s,"TELEGRAM_WEBHOOK_SECRET",require("crypto").randomBytes(32).toString("hex"));fs.writeFileSync(f,s)'
```

Then ask them to open `.dev.vars` and fill in the other four. Send them this list in one message:

- `TELEGRAM_BOT_TOKEN`: message [@BotFather](https://t.me/botfather), send `/newbot`, and copy the token. Then open the new bot and press **Start**. When moving from v1, use the same bot and copy its token from the old server.
- `TELEGRAM_OWNER_ID`: their numeric id, from [@userinfobot](https://t.me/userinfobot).
- `ANTHROPIC_API_KEY`: from the [Claude Console](https://platform.claude.com). The account needs some credit. Suggest a monthly spending limit while they are there.
- `GITHUB_TOKEN`: [this link](https://github.com/settings/personal-access-tokens/new?name=to&description=Saves+links+to+my+collection&expires_in=366&contents=write) fills in most of the form. They choose **Only select repositories** and pick the collection.

## 5. Deploy

Once they say the file is filled in and agree to deploy:

```
npm run deploy
```

It names any setting that is still empty. When it succeeds, note the `https://….workers.dev` address it prints. Nothing reaches the bot yet.

**Moving from v1:** do steps 4 and 5 of the upgrade guide now, before connecting.

## 6. Connect Telegram

When moving from v1, this takes the bot over from the old server, so ask first.

```
npm run connect -- https://THE-ADDRESS
```

It checks GitHub, Claude and Telegram, and changes nothing in Telegram until GitHub and Claude work. If a setting is wrong, it says which. After they fix `.dev.vars`, run `npm run deploy` again, then connect again.

When it works, the bot greets them in Telegram.

## 7. Check it end to end

Ask them to send the bot any link. Within half a minute it replies `kept.` with its guess. Then pull the collection and check that `index.md` has the link.

| The bot says | What it means |
|---|---|
| nothing, after a minute | Run `npx wrangler tail` in the background, because it never exits by itself. Ask them to send another link, read the error, then stop it |
| `no guess this time` | The Claude key has no credit, or the account doesn't allow 30-day data retention, which Claude Opus 5.6 needs |
| `i couldn't read the page` | That site blocks bots. The link is still saved. Try another |
| `that didn't work: GitHub…` | The token expired or lost access to the collection |

## 8. Make it theirs

Ask: "What do you love that your links might not show yet? And is there anything you're done with?" Write their answer into `me.md` in the collection, close to their own words:

```
# Me

## What I love
- …

## Done with
- …
```

If the collection already has 10 or more links, follow the instructions inside its `taste.md` to write the first version.

## 9. Tell them how to use it

- Send links to the bot. Adding words is optional.
- Once they have five links, it sends one new find on Mondays. On Thursdays it brings back something they saved at least two months ago.
- In any project, say: "Read /path/to/collection/taste.md and use my taste for this." Give them the real path.
