import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";

/**
 * The Neon branches these scripts may use. `file` holds the branch's direct
 * connection string, and git ignores it. `id` is the branch's ID in the Neon
 * console: it isn't a secret, and it proves that the string in the file leads to
 * the right branch. Any other branch, production included, is refused.
 *
 * An id of null means this step's branch isn't confirmed yet, so every connection
 * to it is refused. Never put step 5's IDs here: its branches are still graded.
 */
export type Branch = "dev" | "step-06";
const BRANCHES: Record<Branch, { file: string; id: string | null }> = {
  dev: { file: ".dev.vars", id: null },
  "step-06": { file: "db/.env.step-06", id: "br-holy-wind-bgiwfj39" },
};

export function isBranch(value: unknown): value is Branch {
  return typeof value === "string" && Object.hasOwn(BRANCHES, value);
}

const ROOT = join(import.meta.dirname, "..");

export async function connectionStringFor(branch: Branch): Promise<string> {
  const { file } = BRANCHES[branch];
  const text = await readFile(join(ROOT, file), "utf8").catch(() => {
    throw new Error(`${file} doesn't exist yet. Create it and add DATABASE_URL.`);
  });
  return parseConnectionString(text, file);
}

/** Finds the address in a file's text. No error here ever repeats it, because it holds the password. */
export function parseConnectionString(text: string, file: string): string {
  const value = parseEnv(text).DATABASE_URL;
  if (!value) throw new Error(`${file} has no DATABASE_URL line.`);
  if (!/^postgres(ql)?:\/\//.test(value) || !URL.canParse(value)) {
    throw new Error(`DATABASE_URL in ${file} isn't a Postgres address: it must start with postgresql://`);
  }
  return value;
}

const notConfirmed = (branch: Branch) =>
  `Stopped, nothing was changed. The ${branch} branch has no confirmed ID yet. Add its Neon branch ID to db/connect.ts.`;

/** Throws unless `actual`, the ID the database itself reports, is the one confirmed for this branch. */
export function checkBranchId(branch: Branch, actual: string | null, id = BRANCHES[branch].id): void {
  const { file } = BRANCHES[branch];
  if (!id) throw new Error(notConfirmed(branch));
  const reached = actual ? `Neon branch ${actual}` : "a database that isn't on Neon";
  if (actual !== id) {
    throw new Error(`Stopped, nothing was changed. ${file} leads to ${reached}, but ${branch} is ${id}. Copy the ${branch} branch's connection string again.`);
  }
}

/** Connects to a branch the way migrations need to: directly, not through Neon's pooler. */
export async function connectDirect(branch: Branch): Promise<Client> {
  // Checked before connecting, so an unconfirmed address is never contacted.
  if (!BRANCHES[branch].id) throw new Error(notConfirmed(branch));
  const connectionString = await connectionStringFor(branch);
  const { hostname } = new URL(connectionString);
  if (hostname.includes("-pooler")) {
    throw new Error(`DATABASE_URL in ${BRANCHES[branch].file} is the pooled address. Turn off "Connection pooling" in Neon and copy it again.`);
  }
  if (branch === "step-06") {
    // Catches pasting the dev branch's address into the file for the graded branch.
    const dev = await connectionStringFor("dev").catch(() => null);
    if (dev && new URL(dev).hostname === hostname) {
      throw new Error("The dev and step-06 files point at the same Neon branch. Each needs its own address.");
    }
  }
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  client.on("error", () => console.error("The database connection was lost."));
  await client.connect();
  try {
    // Neon tells every connection which branch it is on.
    const { rows } = await client.query<{ id: string | null }>("SELECT current_setting('neon.branch_id', true) AS id");
    checkBranchId(branch, rows[0]?.id || null);
  } catch (error) {
    await client.end();
    throw error;
  }
  return client;
}
