import { connectPage } from "./connect.ts";
import { addToLatest, answerOldFriend, forget, keep } from "./keep.ts";
import { cleanUrl } from "./links.ts";
import { secretMatches } from "./secret.ts";
import { escapeHtml, linkHtml, linksIn, ownWords, removeButtons, say, textOf, toast } from "./telegram.ts";
import type { Message, Tap, Update } from "./telegram.ts";
import { GREETING, HELP } from "./voice.ts";
import { sendPostcard, turnDown } from "./wander.ts";

// Cloudflare's free plan allows 50 requests per message, and one Hacker News link can take 15.
const MAX_LINKS = 3;

async function tellFailure(env: Env, error: unknown, url?: string): Promise<void> {
  console.error("failed", { url, error: error instanceof Error ? error.stack : String(error) });
  const reason = escapeHtml(error instanceof Error ? error.message : String(error));
  await say(env, `that didn't work: ${reason}${url ? `\n${linkHtml({ url, title: url })}` : ""}`);
}

async function attempt(env: Env, work: () => Promise<void>, url?: string): Promise<void> {
  try {
    await work();
  } catch (error) {
    await tellFailure(env, error, url).catch((silence) => console.error("owner not told", String(silence)));
  }
}

async function hear(env: Env, message: Message): Promise<void> {
  const now = new Date(message.date * 1000);
  const words = ownWords(message);
  const links = [...new Set(linksIn(message))];
  const isReply = message.reply_to_message !== undefined;
  const repliedTo = message.reply_to_message && linksIn(message.reply_to_message)[0];
  const [command, argument] = words.startsWith("/") ? words.split(/\s+/) : [];

  if (command === "/start") return say(env, GREETING);
  if (command === "/forget" && argument === "last") return say(env, await forget(env, "last"));
  if (command === "/forget" && repliedTo) return say(env, await forget(env, { url: repliedTo }));
  if (command) return say(env, HELP);

  for (const url of links.slice(0, MAX_LINKS)) {
    await attempt(env, async () => say(env, await keep(env, { url, words, isReply: false, now })), url);
  }
  if (links.length > MAX_LINKS) return say(env, `i can only carry ${MAX_LINKS} links at a time. send the rest in another message.`);
  if (links.length) return;
  if (words && repliedTo) return say(env, await keep(env, { url: repliedTo, words, isReply, now }));
  return say(env, words && !isReply ? await addToLatest(env, { words, isReply, now }) : HELP);
}

async function onTap(env: Env, tap: Tap): Promise<void> {
  const { data, message } = tap;
  const found = message && linksIn(message)[0];
  if (!found || !data) return;
  const url = cleanUrl(found);
  const now = new Date();
  await toast(env, tap, "one moment");
  if (data === "keep") await say(env, await keep(env, { url, words: "", isReply: false, now }));
  else if (data === "nah") await turnDown(env, url, textOf(message), now);
  else if (data === "still" || data === "over") {
    const problem = await answerOldFriend(env, url, data, now);
    if (problem) await say(env, problem);
  }
  await removeButtons(env, message);
}

async function handle(env: Env, { message, callback_query: tap }: Update): Promise<void> {
  const from = message?.from?.id ?? tap?.from.id;
  if (String(from) !== env.TELEGRAM_OWNER_ID) return;
  if (message?.chat.type === "private") await attempt(env, () => hear(env, message));
  if (tap) await attempt(env, () => onTap(env, tap));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/connect") return connectPage(request, env);
    if (pathname !== "/telegram" || request.method !== "POST") return new Response("orchurator is here.\n");
    const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!(await secretMatches(secret, env.TELEGRAM_WEBHOOK_SECRET))) return new Response(null, { status: 403 });
    const work = handle(env, await request.json<Update>());
    ctx.waitUntil(work);
    await work;
    return new Response(null);
  },

  async scheduled({ scheduledTime }, env): Promise<void> {
    await attempt(env, () => sendPostcard(env, new Date(scheduledTime)));
  },
} satisfies ExportedHandler<Env>;
