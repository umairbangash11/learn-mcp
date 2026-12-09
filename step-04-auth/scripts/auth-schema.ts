/**
 * Loaded only by Better Auth's CLI (`npm run auth:generate`) to work out which
 * tables the configured plugins need, as SQL for D1.
 *
 * The CLI runs in Node, where there is no D1 binding. D1 is SQLite, so we hand
 * Better Auth an empty in-memory SQLite database (Node's built-in node:sqlite)
 * to compare against: the result is the full CREATE TABLE script for a fresh
 * D1 database. It is never written to; it disappears when the CLI exits.
 *
 * The URL and secret are placeholders: generating a schema never signs or
 * serves anything.
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth/create-auth";

export const auth = createAuth({
  db: undefined,
  schemaDatabase: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:8787",
  secret: "schema-generation-only-not-a-real-secret",
});
