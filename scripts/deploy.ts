import { spawnSync } from "node:child_process";
import { ROOT, readSettings } from "./settings.ts";

const { status } = spawnSync("npx", ["wrangler", "deploy", "--secrets-file", ".dev.vars", ...process.argv.slice(2)], {
  cwd: ROOT,
  env: { ...process.env, ...readSettings() },
  stdio: "inherit",
});
process.exitCode = status ?? 1;
