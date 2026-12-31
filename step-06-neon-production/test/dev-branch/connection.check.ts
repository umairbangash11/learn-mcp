import { expect, it } from "vitest";
import { readDatabase } from "../../src/db/client";

// Not part of `npm test`. Run it with `npm run db:check`: it uses the address in
// .dev.vars, from inside the Workers runtime, and only reads.
it("reaches the Neon dev branch, which runs Postgres 18", async () => {
  const [row] = await readDatabase((query) =>
    query<{ one: number; version: string }>("SELECT 1 AS one, current_setting('server_version') AS version"),
  );
  expect(row?.one).toBe(1);
  expect(row?.version).toMatch(/^18\./);
});
