import { join } from "node:path";
import { connectDirect, isBranch } from "./connect.ts";
import { migrate } from "./migrate.ts";

// Usage: npm run db:migrate -- dev        (or step-05)
const branch = process.argv[2];

/** Database errors can name the host and user, so print only their code and, for SQL mistakes, the message. */
function explain(error: unknown): string {
  const { code, message, cause } = error as { code?: string; message?: string; cause?: unknown };
  if (cause) return `${message}\n  ${explain(cause)}`;
  if (!code) return message ?? "Unknown error.";
  return code.startsWith("42") ? `${message} (${code})` : `Database error ${code}.`;
}

try {
  if (!isBranch(branch)) throw new Error("Say which Neon branch: npm run db:migrate -- dev   (or step-05)");
  const client = await connectDirect(branch);
  console.log(`Connected to ${branch}, and its branch ID is the confirmed one.`);
  try {
    const applied = await migrate(client, join(import.meta.dirname, "migrations"));
    console.log(applied.length ? `Applied to ${branch}:\n- ${applied.join("\n- ")}` : `${branch} is up to date.`);
  } finally {
    await client.end();
  }
} catch (error) {
  console.error(explain(error));
  process.exitCode = 1;
}
