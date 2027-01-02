import { connectDirect } from "./connect.ts";
import { makeEnterprise, readEntry } from "./tenants.ts";

// Usage: npm run db:tier -- step-07 <office ID>              shows the office's tier
//        npm run db:tier -- step-07 <office ID> enterprise   gives it the dedicated database
// The tier list is in the shared database, so the branch is dev or step-07.
const [branch, orgId, tier] = process.argv.slice(2);

try {
  if ((branch !== "dev" && branch !== "step-07") || !orgId || (tier !== undefined && tier !== "enterprise")) {
    throw new Error("Say which branch and office: npm run db:tier -- step-07 <office ID>   (add enterprise to change it)");
  }
  const client = await connectDirect(branch);
  try {
    if (tier) await makeEnterprise(client, orgId, "HYPERDRIVE_ENTERPRISE");
    const entry = await readEntry(client, orgId);
    console.log(entry ? `${orgId} on ${branch}: ${entry.tier}, through ${entry.binding}.` : `${orgId} isn't in the tier list on ${branch}.`);
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can name the host and user, so print only its code.
  const { code, message } = error as { code?: string; message?: string };
  if (code === "23505") console.error("Another office already has that dedicated database. Nothing was changed.");
  else console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
