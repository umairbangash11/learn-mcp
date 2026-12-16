import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime (workerd), using the same
// cloudflare.config.ts as `cf dev` and `cf deploy`.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          // Made up for the tests: no real secret is needed to run them.
          BETTER_AUTH_SECRET: "test-secret-used-only-by-vitest-0123456789",
          BETTER_AUTH_URL: "http://localhost",
          // The same SQL files that are applied to D1.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // The first run starts workerd and bundles the Worker, which can take a
    // few seconds on a cold machine. Vitest's 5-second default is too tight.
    testTimeout: 30_000,
  },
}));
