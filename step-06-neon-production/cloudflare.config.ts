import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint as a module (not a path string) lets cf type the
// Worker's exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Each step deploys as its own Worker, so earlier steps stay live while they are
// graded. compatibilityDate is the day this step was created, in UTC. No
// nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
// DB is this step's own D1 auth database, never step 5's. The sales are in Neon.

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-31",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// Better Auth's database: users, sessions, offices (organizations),
			// members and OAuth clients. Auth data only; business data never goes
			// here. This step's own database (learn-mcp-step-06-auth). Its
			// migrations live in ./migrations and are applied with
			// `cf d1 migrations apply <id> --dir migrations --local` first,
			// because without --local that command writes to the remote database.
			DB: bindings.d1({
				id: "6a8467b8-ddcd-4306-98d8-b4f1928d3d34",
			}),
			// Set with `cf workers secrets update <NAME>` when deployed, and in
			// .dev.vars (which git ignores) for `cf dev`. Never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
			// The way to the sales in Neon. Hyperdrive holds the step-06 branch's address
			// and the connector role's password, so this Worker has neither. Its query
			// caching is off: the cache can't see which company a query ran for.
			// `cf dev` uses the dev branch instead, from .env (see .env.example).
			HYPERDRIVE: bindings.hyperdrive({
				// Not made yet: replace with the ID that `cf hyperdrive create` prints.
				id: "00000000000000000000000000000000",
			}),
		},
	},
});
