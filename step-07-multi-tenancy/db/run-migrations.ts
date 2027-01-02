import { join } from "node:path";
import { LIVE_BRANCHES } from "./branches.ts";
import { type Branch, connectDirect, isBranch } from "./connect.ts";
import { migrate } from "./migrate.ts";
import { migrateAll } from "./migrate-all.ts";

// Usage: npm run db:migrate -- dev        (or step-07, or enterprise)
//        npm run db:migrate:all           every customer's live database. Try dev first.
const target = process.argv[2];

/** Database errors can name the host and user, so print only their code and, for SQL mistakes, the message. */
function explain(error: unknown): string {
  const { code, message, cause } = error as { code?: string; message?: string; cause?: unknown };
  if (cause) return `${message}\n  ${explain(cause)}`;
  if (!code) return message ?? "Unknown error.";
  return code.startsWith("42") ? `${message} (${code})` : `Database error ${code}.`;
}

async function migrateOne(name: string): Promise<string[]> {
  const client = await connectDirect(name as Branch);
  console.log(`Connected to ${name}, and its branch ID is the confirmed one.`);
  try {
    return await migrate(client, join(import.meta.dirname, "migrations"));
  } finally {
    await client.end();
  }
}

if (target !== "all" && !isBranch(target)) {
  console.error("Say which database: npm run db:migrate -- dev   (or step-07, or enterprise), or npm run db:migrate:all");
  process.exitCode = 1;
} else {
  const outcomes = await migrateAll(target === "all" ? LIVE_BRANCHES : [target], migrateOne);
  for (const { name, applied, error } of outcomes) {
    if (!applied) console.error(`FAILED ${name}: ${explain(error)}`);
    else console.log(applied.length ? `Applied to ${name}:\n- ${applied.join("\n- ")}` : `${name} is up to date.`);
  }
  const failed = outcomes.filter((o) => !o.applied);
  if (failed.length) {
    if (target === "all") console.error(`${failed.length} of ${outcomes.length} databases may be behind: ${failed.map((o) => o.name).join(", ")}.`);
    process.exitCode = 1;
  }
}
