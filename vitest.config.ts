import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TELEGRAM_BOT_TOKEN: "bot-token",
          TELEGRAM_OWNER_ID: "42",
          TELEGRAM_WEBHOOK_SECRET: "hook-secret",
          ANTHROPIC_API_KEY: "claude-key",
          GITHUB_TOKEN: "github-token",
          GITHUB_REPO: "owner/taste",
          GITHUB_BRANCH: "main",
        },
      },
    }),
  ],
  test: { setupFiles: ["./tests/setup.ts"] },
});
