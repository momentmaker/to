import { readSettings } from "./settings.ts";

const [workerUrl] = process.argv.slice(2);
if (!workerUrl?.startsWith("https://")) throw new Error("usage: npm run connect -- https://to.<your-subdomain>.workers.dev");

const body = new URLSearchParams({ secret: readSettings().TELEGRAM_WEBHOOK_SECRET ?? "" });
const response = await fetch(new URL("/connect", workerUrl), { method: "POST", body });
console.log((await response.text()).trim());
process.exitCode = response.ok ? 0 : 1;
