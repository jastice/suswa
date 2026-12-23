import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      // The AI binding is mocked in tests, so don't try to reach Cloudflare.
      remoteBindings: false,
      miniflare: {
        bindings: {
          TELEGRAM_WEBHOOK_SECRET: "tg-secret",
          TELEGRAM_BOT_TOKEN: "123:bot-token",
          SUSWA_TOKEN: "test-token",
          GROK_WEBHOOK_URL: "https://grok.test/hook",
          GROK_WEBHOOK_KEY: "grok-key",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
  },
});
