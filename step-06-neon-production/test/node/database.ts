import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client } from "pg";
import { migrate } from "../../db/migrate.ts";

export interface OwnDatabase {
  client: Client;
  /** Another connection, as the owner or as the given role. */
  connect(as?: { user: string; password: string }): Promise<Client>;
  drop(): Promise<void>;
}

async function connectTo(url: URL): Promise<Client> {
  const client = new Client({ connectionString: url.href });
  await client.connect();
  return client;
}

/** An empty database for one test file, on the test run's Postgres, so files can't disturb each other. */
export async function createDatabase(): Promise<OwnDatabase> {
  const main = new URL(process.env.TEST_DATABASE_URL ?? "");
  const url = new URL(main);
  const name = `test_${randomBytes(6).toString("hex")}`;
  url.pathname = `/${name}`;
  const onServer = async (sql: string) => {
    const admin = await connectTo(main);
    await admin.query(sql);
    await admin.end();
  };
  await onServer(`CREATE DATABASE ${name}`);
  const client = await connectTo(url);
  return {
    client,
    connect: (as) => {
      const address = new URL(url);
      if (as) [address.username, address.password] = [as.user, as.password];
      return connectTo(address);
    },
    drop: async () => {
      await client.end();
      await onServer(`DROP DATABASE ${name}`);
    },
  };
}

/** The same, with the real migrations applied. */
export async function createMigratedDatabase(): Promise<OwnDatabase> {
  const database = await createDatabase();
  await migrate(database.client, join(import.meta.dirname, "../../db/migrations"));
  return database;
}
