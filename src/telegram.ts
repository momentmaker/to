interface Entity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}

export interface Message {
  message_id: number;
  date: number;
  from?: { id: number };
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  entities?: Entity[];
  caption_entities?: Entity[];
  forward_origin?: object;
  reply_to_message?: Message;
}

export interface Tap {
  id: string;
  from: { id: number };
  data?: string;
  message?: Message;
}

export interface Update {
  message?: Message;
  callback_query?: Tap;
}

async function call(env: Env, method: string, body: object): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Telegram answered ${response.status} to ${method}: ${await response.text()}`);
}

export async function listenAt(env: Env, url: string): Promise<void> {
  await call(env, "setWebhook", {
    url,
    secret_token: env.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
    // One at a time, so words typed right after a link arrive once it is saved.
    max_connections: 1,
  });
  await call(env, "setMyCommands", {
    commands: [
      { command: "forget", description: "reply to a link with this, or send /forget last" },
      { command: "help", description: "how this works" },
    ],
  });
}

export const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const linkHtml = ({ url, title }: { url: string; title: string }) => `<a href="${escapeHtml(url)}">${escapeHtml(title)}</a>`;

export function say(env: Env, html: string, buttons?: Record<string, string>): Promise<void> {
  return call(env, "sendMessage", {
    chat_id: env.TELEGRAM_OWNER_ID,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(buttons && {
      reply_markup: { inline_keyboard: [Object.entries(buttons).map(([callback_data, text]) => ({ text, callback_data }))] },
    }),
  });
}

export async function toast(env: Env, tap: Tap, text: string): Promise<void> {
  await call(env, "answerCallbackQuery", { callback_query_id: tap.id, text }).catch((error) => console.warn("no toast", String(error)));
}

export async function removeButtons(env: Env, { chat, message_id }: Message): Promise<void> {
  await call(env, "editMessageReplyMarkup", { chat_id: chat.id, message_id }).catch((error) => console.warn("buttons stayed", String(error)));
}

export const textOf = (message: Message) => message.text ?? message.caption ?? "";
const entitiesOf = (message: Message) => message.entities ?? message.caption_entities ?? [];

export function linksIn(message: Message): string[] {
  const text = textOf(message);
  return entitiesOf(message).flatMap(({ type, offset, length, url }) => {
    if (type === "text_link") return url && /^https?:/i.test(url) ? [url] : [];
    return type === "url" ? [text.slice(offset, offset + length)] : [];
  });
}

export function ownWords(message: Message): string {
  if (message.forward_origin) return "";
  const urls = entitiesOf(message).filter(({ type }) => type === "url");
  return urls
    .toSorted((a, b) => b.offset - a.offset)
    .reduce((text, { offset, length }) => text.slice(0, offset) + text.slice(offset + length), textOf(message))
    .trim();
}
