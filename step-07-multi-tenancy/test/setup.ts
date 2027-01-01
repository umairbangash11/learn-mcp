import { applyD1Migrations, env } from "cloudflare:test";

// Every test file starts with an empty D1 database, so give it the tables.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
