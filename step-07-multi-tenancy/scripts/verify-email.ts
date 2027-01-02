import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

// Usage: npm run auth:verify -- live ola@example.com            shows the account
//        npm run auth:verify -- live ola@example.com confirmed  marks its address as verified
// Say local instead of live for the accounts that `cf dev` uses.
//
// The server sends no email, so a person does what a code in the inbox would do. Before
// you say confirmed, ask the real owner of the address, through a channel you already
// trust, whether they made THIS account: a stranger can sign up with their address first.
const [where, rawEmail = "", confirmed] = process.argv.slice(2);
const email = rawEmail.toLowerCase();
const ROOT = join(import.meta.dirname, "..");

interface Account {
  name: string;
  createdAt: string;
  emailVerified: number;
}

/** Runs one statement in the sign-in database. (`cf d1 query` can't do that locally, `raw` can.) The address goes in as a parameter, never in the SQL. */
async function query(sql: string): Promise<Account[]> {
  const config = await readFile(join(ROOT, "cloudflare.config.ts"), "utf8");
  const id = /\bDB: bindings\.d1\(\{\s*id: "([0-9a-f-]{36})"/.exec(config)?.[1];
  if (!id) throw new Error("Can't find the sign-in database in cloudflare.config.ts.");
  const args = [join(ROOT, "node_modules/cf/bin/cf"), "d1", "raw", id, "--sql", sql, "--params", email];
  if (where === "local") args.push("--local");
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: ROOT });
  const [reply] = JSON.parse(stdout) as { results?: { columns: string[]; rows: unknown[][] } }[];
  if (!reply?.results) throw new Error("The database gave an answer this script doesn't understand.");
  const { columns, rows } = reply.results;
  return rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])) as unknown as Account);
}

try {
  if ((where !== "local" && where !== "live") || !/^[^\s@-][^\s@]*@[^\s@]+$/.test(email) || ![undefined, "confirmed"].includes(confirmed)) {
    throw new Error("Say which accounts and which address: npm run auth:verify -- live ola@example.com   (add confirmed to mark it)");
  }
  const find = () => query('select name, createdAt, emailVerified from "user" where email = ?');
  let [account] = await find();
  if (!account) throw new Error(`No ${where} account uses ${email}. The person signs up first.`);
  if (confirmed && !account.emailVerified) {
    await query('update "user" set emailVerified = 1 where email = ?');
    [account] = await find();
  }
  console.log(`${email} (${where}): ${account?.name}, signed up ${account?.createdAt}. ${account?.emailVerified ? "Verified." : "Not verified."}`);
} catch (error) {
  const { message, stderr } = error as { message: string; stderr?: string };
  console.error(stderr?.trim() || message);
  process.exitCode = 1;
}
