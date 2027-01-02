import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint as a module (not a path string) lets cf type the
// Worker's exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Each step deploys as its own Worker, so earlier steps stay live while they are
// graded. compatibilityDate is the newest date the pinned Workers runtime supports
// (this step was created on 2027-01-01 UTC, one day later). No
// nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
// DB is this step's own D1 auth database, never an earlier step's. The sales are in Neon.

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-31",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			// Better Auth's database: users, sessions, offices (organizations),
			// members and OAuth clients. Auth data only; business data never goes
			// here. This step's own database (learn-mcp-step-07-auth). Its
			// migrations live in ./migrations and are applied with
			// `cf d1 migrations apply <id> --dir migrations --local` first,
			// because without --local that command writes to the remote database.
			DB: bindings.d1({
				id: "e8701996-5b51-4f35-9eb1-3206bc8e28e3",
			}),
			// Set with `cf workers secrets update <NAME>` when deployed, and in
			// .dev.vars (which git ignores) for `cf dev`. Never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
			// The way to the sales in Neon. Hyperdrive holds the step-07 branch's address
			// and the connector role's password, so this Worker has neither. Its query
			// caching is off: the cache can't see which company a query ran for.
			// `cf dev` uses the dev branch instead, from .env (see .env.example).
			HYPERDRIVE: bindings.hyperdrive({
				id: "8380b90727b44657964bdb80aa9343be",
			}),
			// The large retailer's own database, in its own Neon project. Only
			// src/tenant/router.ts chooses between the two.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "a17466af46574dea8a5b85b6862a2352",
			}),
			// A quick copy of each company's settings (learn-mcp-step-07-settings). Neon has
			// the real ones. Every key starts with the company: see src/tenant/names.ts.
			SETTINGS_CACHE: bindings.kv({
				id: "b1ec8e2f9ab1409f9bee053826ce64bf",
			}),
		},
	},
});
