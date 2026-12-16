declare namespace Cloudflare {
  interface Env {
    /** The files in migrations/, set in vitest.config.ts. */
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
