import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint as a module (not a path string) lets cf type the
// Worker's exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Each step deploys as its own Worker, so earlier steps stay live while they are
// graded. compatibilityDate is the day this step was created, in UTC. No
// nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
// NOTES is this step's own KV namespace (learn-mcp-step-05-notes), never step 4's,
// and DB is this step's own D1 auth database.

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-22",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			NOTES: bindings.kv({
				id: "f5efcf97137f491e8b0b85b453746787",
			}),
			// Better Auth's database: users, sessions, offices (organizations),
			// members and OAuth clients. Auth data only; business data never goes
			// here. This step's own database (learn-mcp-step-05-auth). Its
			// migrations live in ./migrations and are applied with
			// `cf d1 migrations apply <id> --dir migrations --local` first,
			// because without --local that command writes to the remote database.
			DB: bindings.d1({
				id: "ff7164f4-5916-41f0-bc72-30033538fe07",
			}),
			// Set with `cf workers secrets update <NAME>` when deployed, and in
			// .dev.vars (which git ignores) for `cf dev`. Never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
			// The Neon connection string: the dev branch in .dev.vars, and the step-05
			// branch when deployed. Business data lives there, never in D1.
			DATABASE_URL: bindings.secret(),
		},
	},
});
