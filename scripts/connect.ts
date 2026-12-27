import { readSettings } from "./settings.ts";

const [workerUrl] = process.argv.slice(2);
if (!workerUrl?.startsWith("https://")) throw new Error("usage: npm run connect -- https://to.<your-subdomain>.workers.dev");

const body = new URLSearchParams({ secret: readSettings().TELEGRAM_WEBHOOK_SECRET ?? "" });
const response = await fetch(new URL("/connect", workerUrl), { method: "POST", body });
const reply = (await response.text()).trim();
const connected = response.ok && reply.startsWith("connected.");
if (connected || !response.ok) console.log(reply);
else console.error("that address isn't running this version of the bot. check it, run npm run deploy, then try again. nothing was changed.");
process.exitCode = connected ? 0 : 1;
