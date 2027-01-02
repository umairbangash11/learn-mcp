import { connectDirect, isBranch } from "./connect.ts";
import { seedCompany } from "./seed.ts";
import { readEntry } from "./tenants.ts";

// Usage: npm run db:seed -- dev <office ID>        (or step-07, or enterprise)
// It refuses a database that isn't the office's own, where nobody would ever see the sales.
const [branch, orgId] = process.argv.slice(2);

try {
  if (!isBranch(branch) || !orgId) throw new Error("Say which branch and office: npm run db:seed -- dev <office ID>");
  // The tier list is in the shared database, also for an office that has its own.
  const shared = await connectDirect(branch === "enterprise" ? "step-07" : branch);
  const entry = await readEntry(shared, orgId).finally(() => shared.end());
  if (!entry) throw new Error("That office isn't in the tier list, so nothing was copied. Sign up first, which creates the office.");
  if ((entry.tier === "enterprise") !== (branch === "enterprise")) {
    throw new Error(`That office is on the ${entry.tier} tier, so its sales don't belong on ${branch}. Nothing was copied.`);
  }
  const client = await connectDirect(branch);
  try {
    const copied = await seedCompany(client, orgId);
    console.log(`Copied the demo sales to office ${orgId} on ${branch}:`);
    console.table(copied);
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can name the host and user, so print only its code.
  const { code, message } = error as { code?: string; message?: string };
  console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
