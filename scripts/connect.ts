import { readSettings } from "./settings.ts";

const [workerUrl] = process.argv.slice(2);
const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret } = readSettings();
if (!workerUrl?.startsWith("https://")) throw new Error("usage: npm run connect -- https://to.<your-subdomain>.workers.dev");
if (!token || !secret) throw new Error("fill in .dev.vars first");

async function call(method: string, body: object): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const { ok, description } = (await response.json()) as { ok: boolean; description?: string };
  if (!ok) throw new Error(`${method}: ${description}`);
}

await call("setWebhook", {
  url: new URL("/telegram", workerUrl).href,
  secret_token: secret,
  allowed_updates: ["message", "callback_query"],
  // One at a time, so words typed right after a link arrive once it is saved.
  max_connections: 1,
});
await call("setMyCommands", {
  commands: [
    { command: "forget", description: "reply to a link with this, or send /forget last" },
    { command: "help", description: "how this works" },
  ],
});
console.log("connected. send your bot a link.");
