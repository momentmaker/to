import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { ROOT, SETTINGS_FILE, readSettings } from "./settings.ts";

/** Cloudflare's builder has no .dev.vars: there, the settings are already on the Worker. */
const settings = existsSync(join(ROOT, SETTINGS_FILE)) ? readSettings() : undefined;

const names = Object.keys(parseEnv(readFileSync(join(ROOT, ".dev.vars.example"), "utf8")));
const empty = settings ? names.filter((name) => !settings[name]) : [];
if (empty.length) {
  console.error(`fill these in first, in ${SETTINGS_FILE}: ${empty.join(", ")}`);
  process.exit(1);
}

const { status } = spawnSync("npx", ["wrangler", "deploy", ...(settings ? ["--secrets-file", SETTINGS_FILE] : []), ...process.argv.slice(2)], {
  cwd: ROOT,
  env: { ...process.env, ...settings },
  stdio: "inherit",
});
process.exitCode = status ?? 1;
