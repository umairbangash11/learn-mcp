import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { builtinModules } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { esmExternalRequirePlugin } from "vite";
import { defineConfig } from "vitest/config";
import { connectionStringFor } from "./db/connect.ts";

const NODE_MODULES = builtinModules.flatMap((name) => [name, `node:${name}`]);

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
  if (checkingDevBranch) process.env.TEST_DATABASE_URL = await connectionStringFor("dev");

  // The Postgres that test/postgres.ts starts for this run, with a password made up
  // here. Vitest loads this file more than once, so keep the first address: otherwise
  // Postgres and the Worker would each get a different one.
  process.env.TEST_DATABASE_URL ??= `postgresql://postgres:${randomBytes(24).toString("hex")}@127.0.0.1:${await freePort()}/learn_mcp_test`;
  const databaseUrl = process.env.TEST_DATABASE_URL;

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
                  DATABASE_URL: databaseUrl,
                  // The same SQL files that are applied to D1.
                  TEST_MIGRATIONS: await readD1Migrations("./migrations"),
                },
              },
            }),
          ],
          test: {
            name: "worker",
            include: [checkingDevBranch ? "test/dev-branch/*.check.ts" : "test/*.test.ts"],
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
