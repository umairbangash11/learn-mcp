declare namespace Cloudflare {
  interface Env {
    /** The files in migrations/, set in vitest.config.ts. */
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    /** The test Postgres as its owner, for writing test data. */
    TEST_OWNER_URL: string;
    /** The same for the second database, which stands for the large retailer's own. */
    TEST_ENTERPRISE_OWNER_URL: string;
  }
}
