import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./create-auth";

/**
 * Used only by `npm run auth:generate`, never by the Worker. The `auth` CLI
 * can't reach a D1 binding, so it reads the same options over an empty
 * in-memory SQLite database and writes the SQL that creates every table.
 */
export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:5173",
  secret: "only-for-generating-the-schema-never-deployed",
  registerCompany: async () => {},
});
