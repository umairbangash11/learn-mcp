import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { Client } from "pg";

/** Where each Neon branch's direct connection string is kept. Git ignores both files. */
const FILES = { dev: ".dev.vars", "step-05": "db/.env.step-05" } as const;
export type Branch = keyof typeof FILES;

export function isBranch(value: unknown): value is Branch {
  return typeof value === "string" && Object.hasOwn(FILES, value);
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

/** Connects to a branch the way migrations need to: directly, not through Neon's pooler. */
export async function connectDirect(branch: Branch): Promise<Client> {
  const connectionString = await connectionStringFor(branch);
  const { hostname } = new URL(connectionString);
  if (hostname.includes("-pooler")) {
    throw new Error(`DATABASE_URL in ${FILES[branch]} is the pooled address. Turn off "Connection pooling" in Neon and copy it again.`);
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
  return client;
}
