import { connectDirect, isBranch } from "./connect.ts";
import { seedCompany } from "./seed.ts";

// Usage: npm run db:seed -- dev <office ID>        (or step-05)
const [branch, orgId] = process.argv.slice(2);

try {
  if (!isBranch(branch) || !orgId) throw new Error("Say which branch and office: npm run db:seed -- dev <office ID>");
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
