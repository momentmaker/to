import { addToLatest, forget, keep } from "./keep.ts";
import { closeButtons, escapeHtml, linksIn, ownWords, say, textOf } from "./telegram.ts";
import type { Message, Tap, Update } from "./telegram.ts";
import { GREETING, HELP } from "./voice.ts";
import { refreshTaste, sendPostcard, turnDown } from "./wander.ts";

async function secretMatches(given: string, expected: string): Promise<boolean> {
  const digest = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function hear(env: Env, message: Message): Promise<void> {
  const now = new Date(message.date * 1000);
  const words = ownWords(message);
  const links = new Set(linksIn(message));
  const repliedTo = message.reply_to_message && linksIn(message.reply_to_message)[0];
  const [command, argument] = words.startsWith("/") ? words.split(/\s+/) : [];

  if (command === "/start") return say(env, GREETING);
  if (command === "/forget" && argument === "last") return say(env, await forget(env, "last"));
  if (command === "/forget" && repliedTo) return say(env, await forget(env, { url: repliedTo }));
  if (command) return say(env, HELP);

  for (const link of links) await say(env, await keep(env, link, words, now));
  if (links.size) return;
  if (words && repliedTo) return say(env, await keep(env, repliedTo, words, now));
  return say(env, words ? await addToLatest(env, words, now) : HELP);
}

async function onTap(env: Env, { id, data, message }: Tap): Promise<void> {
  const url = message && linksIn(message)[0];
  if (!url || (data !== "keep" && data !== "nah")) return;
  await closeButtons(env, id, message, data === "keep" ? "keeping it" : "noted");
  if (data === "nah") return turnDown(env, url, textOf(message), new Date());
  await say(env, await keep(env, url, "", new Date()));
}

async function tellFailure(env: Env, error: unknown): Promise<void> {
  console.error("failed", { error: error instanceof Error ? error.stack : String(error) });
  await say(env, `that didn't work: ${escapeHtml(error instanceof Error ? error.message : String(error))}`);
}

async function attempt(env: Env, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    await tellFailure(env, error);
  }
}

async function handle(env: Env, { message, callback_query: tap }: Update): Promise<void> {
  const from = message?.from?.id ?? tap?.from.id;
  if (String(from) !== env.TELEGRAM_OWNER_ID) return;
  if (message?.chat.type === "private") await attempt(env, () => hear(env, message));
  if (tap) await attempt(env, () => onTap(env, tap));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/telegram") return new Response("orchurator is here.\n");
    const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!(await secretMatches(secret, env.TELEGRAM_WEBHOOK_SECRET))) return new Response(null, { status: 403 });
    const work = handle(env, await request.json<Update>());
    ctx.waitUntil(work);
    await work;
    return new Response(null);
  },

  async scheduled(_controller, env): Promise<void> {
    await attempt(env, () => refreshTaste(env));
    await attempt(env, () => sendPostcard(env));
  },
} satisfies ExportedHandler<Env>;
