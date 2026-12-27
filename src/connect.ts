import STARTER_TASTE from "../collection/taste.md";
import { checkKey } from "./claude.ts";
import { edit, isPrivate } from "./github.ts";
import { TASTE } from "./keep.ts";
import { secretMatches } from "./secret.ts";
import { listenAt, say } from "./telegram.ts";
import { GREETING } from "./voice.ts";

const SETTINGS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_OWNER_ID",
  "TELEGRAM_WEBHOOK_SECRET",
  "ANTHROPIC_API_KEY",
  "GITHUB_TOKEN",
  "GITHUB_REPO",
  "GITHUB_BRANCH",
] as const satisfies (keyof Env)[];

const COLLECTION_HELP =
  "i can't use your collection. check GITHUB_REPO and GITHUB_BRANCH, that the repo is private and has a first commit, and that GITHUB_TOKEN has Contents: read and write.";

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex">
<title>connect orchurator</title>
<style>
  body { font: 1.1rem/1.6 Georgia, serif; max-width: 30rem; margin: 20vh auto; padding: 0 1.5rem; color: #222; background: #faf8f3; }
  input, button { font: inherit; padding: .5rem .75rem; width: 100%; box-sizing: border-box; margin-top: .75rem; }
</style>
<p>paste your TELEGRAM_WEBHOOK_SECRET. i will check your settings, then start listening to your bot.</p>
<form method="post">
  <input name="secret" type="password" aria-label="TELEGRAM_WEBHOOK_SECRET" autocomplete="off" required>
  <button>connect</button>
</form>
</html>
`;

async function step(whatToCheck: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    throw new Error(`${whatToCheck}\n\n${error instanceof Error ? error.message : String(error)}`);
  }
}

const addStarterTaste = (env: Env) =>
  edit(env, async (read) => ({
    result: undefined,
    ...((await read(TASTE)) === null && { commit: { message: "add a starter taste.md", write: { [TASTE]: STARTER_TASTE } } }),
  }));

async function connect(env: Env, webhook: string): Promise<void> {
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length) throw new Error(`these settings are empty: ${missing.join(", ")}`);
  await step("claude turned me away. check ANTHROPIC_API_KEY.", () => checkKey(env));
  await step(COLLECTION_HELP, async () => {
    if (!(await isPrivate(env))) throw new Error(`${env.GITHUB_REPO} is public. it will hold your notes and the text of web pages, so make it private first.`);
    await addStarterTaste(env);
  });
  await step("telegram turned me away. check TELEGRAM_BOT_TOKEN.", () => listenAt(env, webhook));
  await step("i'm connected, but i can't message you. check TELEGRAM_OWNER_ID, and press Start in the chat with your bot.", () => say(env, GREETING));
}

export async function connectPage(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
  if (!env.TELEGRAM_WEBHOOK_SECRET) return new Response("TELEGRAM_WEBHOOK_SECRET is empty. set it on the Worker first.\n", { status: 400 });
  const secret = (await request.formData()).get("secret");
  if (typeof secret !== "string" || !(await secretMatches(secret.trim(), env.TELEGRAM_WEBHOOK_SECRET))) {
    return new Response("that isn't the secret.\n", { status: 403 });
  }
  try {
    await connect(env, new URL("/telegram", request.url).href);
    return new Response("connected. send your bot a link.\n");
  } catch (error) {
    return new Response(`${error instanceof Error ? error.message : String(error)}\n`, { status: 400 });
  }
}
