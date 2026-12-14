import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime (workerd), using the same
// cloudflare.config.ts as `cf dev` and `cf deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest({ config: true }),
  ],
  test: {
    // The first run starts workerd and bundles the Worker, which can take a
    // few seconds on a cold machine. Vitest's 5-second default is too tight.
    testTimeout: 30_000,
  },
});
