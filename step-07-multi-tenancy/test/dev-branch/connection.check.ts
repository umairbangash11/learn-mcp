import { expect, it } from "vitest";
import { BRANCH_IDS } from "../../db/branches";
import { forTenant } from "../../src/db/client";

// Not part of `npm test`. Run it with `npm run db:check`: it uses the address in
// .env, from inside the Workers runtime, and only reads.
it("reaches the Neon dev branch as the connector role, which can't skip row-level security", async () => {
  expect(BRANCH_IDS.dev, "add the dev branch's ID to db/branches.ts").toBeTruthy();
  const [row] = await forTenant({ orgId: "nobody" }, (query) =>
    query<{ version: string; branch: string; role: string; bypass: boolean }>(
      `SELECT current_setting('server_version') AS version, current_setting('neon.branch_id', true) AS branch,
         rolname AS role, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`,
    ),
  );
  expect(row?.version).toMatch(/^18\./);
  expect(row).toMatchObject({ branch: BRANCH_IDS.dev, role: "stockroom_connector", bypass: false });
});
