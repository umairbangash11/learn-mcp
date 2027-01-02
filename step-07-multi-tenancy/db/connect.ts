import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { type Branch, BRANCH_IDS } from "./branches.ts";

export type { Branch };

/** Where each branch's direct address is, as the owner. Git ignores these files. */
const FILES: Record<Branch, string> = { dev: "db/.env.dev", "step-07": "db/.env.step-07", enterprise: "db/.env.enterprise" };

export function isBranch(value: unknown): value is Branch {
  return typeof value === "string" && Object.hasOwn(BRANCH_IDS, value);
}

const ROOT = join(import.meta.dirname, "..");

export async function connectionStringFor(branch: Branch): Promise<string> {
  const file = FILES[branch];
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
  `Stopped, nothing was changed. The ${branch} branch has no confirmed ID yet. Add its Neon branch ID to db/branches.ts.`;

/** Throws unless `actual`, the ID the database itself reports, is the one confirmed for this branch. */
export function checkBranchId(branch: Branch, actual: string | null, id = BRANCH_IDS[branch]): void {
  const file = FILES[branch];
  if (!id) throw new Error(notConfirmed(branch));
  const reached = actual ? `Neon branch ${actual}` : "a database that isn't on Neon";
  if (actual !== id) {
    throw new Error(`Stopped, nothing was changed. ${file} leads to ${reached}, but ${branch} is ${id}. Copy the ${branch} branch's connection string again.`);
  }
}

/** Connects to a branch the way migrations need to: directly, not through Neon's pooler. */
export async function connectDirect(branch: Branch): Promise<Client> {
  // Checked before connecting, so an unconfirmed address is never contacted.
  if (!BRANCH_IDS[branch]) throw new Error(notConfirmed(branch));
  const connectionString = await connectionStringFor(branch);
  const { hostname } = new URL(connectionString);
  if (hostname.includes("-pooler")) {
    throw new Error(`DATABASE_URL in ${FILES[branch]} is the pooled address. Turn off "Connection pooling" in Neon and copy it again.`);
  }
  // Catches pasting one branch's address into another's file.
  for (const other of Object.keys(FILES) as Branch[]) {
    const address = other === branch ? null : await connectionStringFor(other).catch(() => null);
    if (address && new URL(address).hostname === hostname) {
      throw new Error(`The ${branch} and ${other} files point at the same Neon branch. Each needs its own address.`);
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
