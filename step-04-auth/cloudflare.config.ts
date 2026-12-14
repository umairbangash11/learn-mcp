import { bindings, defineConfig } from "cf/config";
// Importing the entrypoint as a module (not a path string) lets cf type the
// Worker's exports, so tests can call exports.default.fetch with full types.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Each step deploys as its own Worker, so earlier steps stay live while they are
// graded. compatibilityDate is the day this step was created, in UTC. No
// nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
// NOTES is this step's own KV namespace (learn-mcp-step-04-notes), never step 3's.

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-14",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			NOTES: bindings.kv({
				id: "927b4e78ddef4c06a642f4de007f839f",
			}),
		},
	},
});
