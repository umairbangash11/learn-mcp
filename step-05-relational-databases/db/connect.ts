import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";

/**
 * The Neon branches these scripts may use. `file` holds the branch's direct
 * connection string, and git ignores it. `id` is the branch's ID in the Neon
 * console: it isn't a secret, and it proves that the string in the file leads to
 * the right branch. A branch with no confirmed ID is always refused.
 */
const BRANCHES = {
  dev: { file: ".dev.vars", id: "br-icy-dream-bgkkoytg" },
  "step-05": { file: "db/.env.step-05", id: null },
} as const;
export type Branch = keyof typeof BRANCHES;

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

/** Throws unless `actual`, the ID the database itself reports, is the one confirmed for this branch. */
export function checkBranchId(branch: Branch, actual: string | null): void {
  const { file, id } = BRANCHES[branch];
  const reached = actual ? `Neon branch ${actual}` : "a database that isn't on Neon";
  if (id === null) {
    throw new Error(`Stopped, nothing was changed. ${file} leads to ${reached}, but no ID is confirmed for ${branch}. Compare it with the Neon console, then add it to db/connect.ts.`);
  }
  if (actual !== id) {
    throw new Error(`Stopped, nothing was changed. ${file} leads to ${reached}, but ${branch} is ${id}. Copy the ${branch} branch's connection string again.`);
  }
}

/** Connects to a branch the way migrations need to: directly, not through Neon's pooler. */
export async function connectDirect(branch: Branch): Promise<Client> {
  const connectionString = await connectionStringFor(branch);
  const { hostname } = new URL(connectionString);
  if (hostname.includes("-pooler")) {
    throw new Error(`DATABASE_URL in ${BRANCHES[branch].file} is the pooled address. Turn off "Connection pooling" in Neon and copy it again.`);
  }
  if (branch === "step-05") {
    // Catches pasting the dev branch's address into the file for the graded branch.
    const dev = await connectionStringFor("dev").catch(() => null);
    if (dev && new URL(dev).hostname === hostname) {
      throw new Error("The dev and step-05 files point at the same Neon branch. Each needs its own address.");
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
