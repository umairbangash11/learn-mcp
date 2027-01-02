import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connectDirect, connectionStringFor, isBranch } from "./connect.ts";
import { inspectIsolation } from "./isolation.ts";
import { allowLogin, CONNECTOR, connectorAddress, hasHyperdrive, hyperdriveRequest, inspectRole, setNewPassword, withEnvLine } from "./role.ts";

// Usage, after the migrations have run on a branch:
//   npm run db:role -- dev password   gives the role a new password, saved for the server but never shown
//   npm run db:role -- dev enable     lets the role sign in, if its rights are right
//   npm run db:role -- dev check      only looks
// The other branches are step-07 and enterprise.
const [branch, action] = process.argv.slice(2);
const ROOT = join(import.meta.dirname, "..");

try {
  if (!isBranch(branch) || !["password", "enable", "check"].includes(action ?? "")) {
    throw new Error("Say which branch and what to do: npm run db:role -- dev password   (or enable, or check)");
  }
  const client = await connectDirect(branch);
  try {
    if (action === "password") {
      // Hyperdrive holds the live password, so changing only one of the two locks the server out.
      // The role's login says nothing here: a new Neon branch copies the role from the last step,
      // its login and its old password included, and that password must be replaced.
      const config = await readFile(join(ROOT, "cloudflare.config.ts"), "utf8");
      const live = { "step-07": "HYPERDRIVE", enterprise: "HYPERDRIVE_ENTERPRISE" };
      if (branch !== "dev" && hasHyperdrive(config, live[branch])) throw new Error(`${CONNECTOR} is in use on ${branch}, so its password wasn't changed.`);
      const owner = await connectionStringFor(branch);
      const password = await setNewPassword(client);
      if (branch === "dev") {
        const file = join(ROOT, ".env");
        const text = await readFile(file, "utf8").catch(() => "");
        const name = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
        await writeFile(file, withEnvLine(text, name, connectorAddress(owner, password)));
        console.log("New password set, and saved in .env.");
      } else {
        await writeFile(join(ROOT, "hyperdrive.json"), hyperdriveRequest(owner, password, branch === "enterprise" ? "learn-mcp-step-07-enterprise" : undefined));
        console.log("New password set, and saved in hyperdrive.json. Delete that file once Hyperdrive is created.");
      }
    }
    if (action === "enable") await allowLogin(client);
    const { canLogin, problems } = await inspectRole(client);
    console.log(`${CONNECTOR} on ${branch}: ${canLogin ? "can sign in" : "can't sign in yet"}.`);
    console.log(problems.length ? `Problems:\n- ${problems.join("\n- ")}` : "It has exactly the rights it should have, and no BYPASSRLS.");
    const gaps = await inspectIsolation(client);
    console.log(gaps.length ? `Row-level security has gaps:\n- ${gaps.join("\n- ")}` : "Row-level security is forced on every table with an org_id.");
    if (problems.length || gaps.length) process.exitCode = 1;
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can hold the statement, and so a password. Print only its code.
  const { code, message } = error as { code?: string; message?: string };
  console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
