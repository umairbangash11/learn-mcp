Live MCP URL: https://learn-mcp-step-01.umairbangash.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served over Streamable HTTP at `/mcp` with no auth.

## How it is built

- `src/index.ts` creates the MCP handler once, at module level, with Cloudflare's stateless `createMcpHandler` (from `agents/mcp/server`). The handler calls a factory, `createServer()`, on **every request**, which builds a new `McpServer` (MCP SDK v2, `@modelcontextprotocol/server` 2.4.0) and registers the tools. Nothing about a request is kept in module scope.
- `src/tools/greet.ts`: `greet` takes a required `name` (1 to 100 characters) and returns a greeting.
- `src/tools/get-time.ts`: `get_time` takes an optional IANA `timezone` (UTC if left out) and returns the current time. An unknown timezone returns a clear, recoverable error (`isError: true`).
- Both tools validate input with a Zod 4 `z.object(...)` schema, return text plus structured content, and are marked read-only.

## Run it locally

From inside `step-01-hello-world/`:

```powershell
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`. To inspect it, run `npx @modelcontextprotocol/inspector` in a second terminal, choose **Streamable HTTP**, enter that URL, click **Connect**, then use **Tools → List Tools** and **Run Tool**.

## Test it

```powershell
npm run typecheck
npm test
```

- `typecheck` regenerates the Worker types (`wrangler types`) and type-checks the source and the tests with TypeScript 7 (no output files; Wrangler does the bundling).
- `test` runs Vitest inside the Workers runtime (`@cloudflare/vitest-plugin`). `test/statelessness.test.ts` sends 20 concurrent `greet` calls with different names and checks that each reply has its own id and name.

## Deploy it

```powershell
npx wrangler login
npm run deploy
```

This deploys the Worker `learn-mcp-step-01` to `https://learn-mcp-step-01.umairbangash.workers.dev`. The MCP endpoint is that URL plus `/mcp`.

## Works in Claude and ChatGPT

- **Claude:** added as a custom connector. The model called `greet` and `get_time`, including the clear error for the made-up timezone `Mars/Base`. Screenshot: `claude.png`.
- **ChatGPT:** added as a custom MCP server in ChatGPT Plugins and called with `@learn-mcp-step-01`. The model called `greet`. Screenshot: `chatgpt.png`.

## Reflection

What I learned: I learned how to build an MCP server, deploy it to a server on Cloudflare, and connect it to Claude and ChatGPT.

What was hard, and how I got past it: Nothing was very hard, but I felt confused because Claude Desktop did the technical work and I felt I had no control. I got past it by seeing that I control the work by giving instructions, approving each change, and testing the results myself.

What I'll learn next: When I asked for the time in Islamabad, Claude did not use my get_time tool and answered on its own. In Step 02 I want to learn how to write better tool descriptions so Claude uses my tool at the right time.
