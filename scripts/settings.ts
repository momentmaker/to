import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export const ROOT = join(import.meta.dirname, "..");

/** Reads .dev.vars alone, so a GITHUB_TOKEN or API key exported in your shell is never used by mistake. */
export function readSettings(): Record<string, string | undefined> {
  return parseEnv(readFileSync(join(ROOT, ".dev.vars"), "utf8"));
}
