import { connectDirect, isBranch } from "./connect.ts";
import { allowLogin, CONNECTOR, inspectRole, setThrowawayPassword } from "./role.ts";

// Usage, after the migrations have run on a branch:
//   npm run db:role -- dev prepare    then reset the role's password in the Neon console
//   npm run db:role -- dev enable     then the role can sign in with that new password
//   npm run db:role -- dev check      only looks
const [branch, action] = process.argv.slice(2);

try {
  if (!isBranch(branch) || !["prepare", "enable", "check"].includes(action ?? "")) {
    throw new Error("Say which branch and what to do: npm run db:role -- dev prepare   (or enable, or check)");
  }
  const client = await connectDirect(branch);
  try {
    if (action === "prepare") {
      const { canLogin } = await inspectRole(client);
      // On a role in use, this would lock the server out.
      if (canLogin) throw new Error(`${CONNECTOR} is already in use on ${branch}. Reset its password in the Neon console instead.`);
      await setThrowawayPassword(client);
      console.log(`Ready. In the Neon console, choose the ${branch} branch, open Roles, and reset the password of ${CONNECTOR}.`);
    }
    if (action === "enable") await allowLogin(client);
    const { canLogin, problems } = await inspectRole(client);
    console.log(`${CONNECTOR} on ${branch}: ${canLogin ? "can sign in" : "can't sign in yet"}.`);
    console.log(problems.length ? `Problems:\n- ${problems.join("\n- ")}` : "It has exactly the rights it should have, and no BYPASSRLS.");
    if (problems.length) process.exitCode = 1;
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can hold the statement, and so a password. Print only its code.
  const { code, message } = error as { code?: string; message?: string };
  console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
