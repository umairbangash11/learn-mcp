import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { builtinModules } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { esmExternalRequirePlugin } from "vite";
import { defineConfig } from "vitest/config";

const NODE_MODULES = builtinModules.flatMap((name) => [name, `node:${name}`]);

/** Cloudflare's tools read a local address for the HYPERDRIVE binding from here. `cf dev` finds it in .env. */
const LOCAL_ADDRESS = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
/** The same for the large retailer's own database. */
const LOCAL_ENTERPRISE_ADDRESS = `${LOCAL_ADDRESS}_ENTERPRISE`;

/** Asks the operating system for a port nothing is using. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

export default defineConfig(async ({ mode }) => {
  // `npm run db:check` tries the real Neon dev branch. Everything else uses a test database.
  const checkingDevBranch = mode === "dev-branch";
  if (checkingDevBranch) {
    const address = parseEnv(await readFile(".env", "utf8").catch(() => ""))[LOCAL_ADDRESS];
    if (!address) throw new Error(`Add ${LOCAL_ADDRESS} to .env first. See .env.example.`);
    process.env[LOCAL_ADDRESS] = address;
    // There is no dedicated database to check, so this one leads nowhere.
    process.env[LOCAL_ENTERPRISE_ADDRESS] = "postgresql://nobody:nothing@127.0.0.1:1/none";
  }

  // The Postgres that test/postgres.ts starts for this run, with a password made up
  // here. Vitest loads this file more than once, so keep the first address: otherwise
  // Postgres and the Worker would each get a different one.
  process.env.TEST_DATABASE_URL ??= `postgresql://postgres:${randomBytes(24).toString("hex")}@127.0.0.1:${await freePort()}/learn_mcp_test`;
  const ownerUrl = process.env.TEST_DATABASE_URL;
  process.env.TEST_ENTERPRISE_URL ??= `${ownerUrl}_enterprise`;
  const enterpriseOwnerUrl = process.env.TEST_ENTERPRISE_URL;

  // The server signs in to the same Postgres as the connector role, as it does when
  // deployed, so a tool that needs a right the role lacks fails here too.
  if (!checkingDevBranch) {
    process.env.TEST_CONNECTOR_PASSWORD ??= randomBytes(24).toString("hex");
    for (const [name, url] of [[LOCAL_ADDRESS, ownerUrl], [LOCAL_ENTERPRISE_ADDRESS, enterpriseOwnerUrl]] as const) {
      const connector = new URL(url);
      connector.username = "stockroom_connector";
      connector.password = process.env.TEST_CONNECTOR_PASSWORD;
      process.env[name] = connector.href;
    }
  }

  return {
    test: {
      globalSetup: checkingDevBranch ? [] : ["./test/postgres.ts"],
      projects: [
        {
          // The Worker's tests run inside the real Workers runtime (workerd), using
          // the same cloudflare.config.ts as `cf dev` and `cf deploy`.
          plugins: [
            cloudflareTest({
              config: true,
              miniflare: {
                bindings: {
                  // Made up for the tests: no real secret is needed to run them.
                  BETTER_AUTH_SECRET: "test-secret-used-only-by-vitest-0123456789",
                  BETTER_AUTH_URL: "http://localhost",
                  // For writing test data. The server's own code never sees this one.
                  TEST_OWNER_URL: ownerUrl,
                  TEST_ENTERPRISE_OWNER_URL: enterpriseOwnerUrl,
                  // The same SQL files that are applied to D1.
                  TEST_MIGRATIONS: await readD1Migrations("./migrations"),
                },
              },
            }),
          ],
          test: {
            name: "worker",
            include: checkingDevBranch ? ["test/dev-branch/*.check.ts"] : ["test/*.test.ts", "test/tenancy/*.test.ts"],
            setupFiles: ["./test/setup.ts"],
            // pg is an older CommonJS package, which the test runtime can't load file by
            // file, so Vite bundles it first (as it does for `cf dev` and `cf deploy`).
            deps: {
              optimizer: {
                ssr: {
                  enabled: true,
                  include: ["pg"],
                  // The same settings Cloudflare's Vite plugin uses for `cf dev`: pick pg's
                  // Cloudflare socket code, and leave Node's own modules (net, events) to
                  // the Workers runtime.
                  rolldownOptions: {
                    platform: "neutral",
                    resolve: { conditionNames: ["workerd", "worker", "module", "browser"], mainFields: ["module", "main"] },
                    plugins: [esmExternalRequirePlugin({ external: NODE_MODULES, skipDuplicateCheck: true })],
                  },
                },
              },
            },
            // The first run starts workerd and bundles the Worker, which can take a
            // few seconds on a cold machine. Vitest's 5-second default is too tight.
            testTimeout: 30_000,
            // Setup signs several people up and loads two databases, so it needs as long as a test.
            hookTimeout: 30_000,
          },
        },
        {
          // The migration runner is a Node script, so its tests run in Node.
          test: {
            name: "node",
            include: checkingDevBranch ? [] : ["test/node/*.test.ts"],
            environment: "node",
            testTimeout: 30_000,
          },
        },
      ],
    },
  };
});
