https://learn-mcp-step-02.umairbangash.workers.dev/mcp

# Step 02 notes: Designing Good Tools

## What the server does

The step 1 demo tools (`greet`, `get_time`) are replaced by four notes tools. Stockroom's customers' sales reps use them to keep account notes, such as "called Ali at Karachi Foods, wants a price list on Friday".

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes newest first, with each note's ID, account, kind, date and an 80-character preview. Pages with `limit` (1–50, default 10) and `cursor`. | read-only, idempotent |
| `get_note` | Returns one note in full by its ID. | read-only, idempotent |
| `create_note` | Saves a new note: `account` (1–120 characters), `kind` (`call`, `meeting`, `email`, `visit` or `other`) and `text` (1–2,000 characters). Returns the note with its new ID. | not idempotent (each call adds a note) |
| `delete_note` | Permanently deletes one note by its ID. | **destructive**, idempotent |

- Every tool returns structured content plus a short text summary.
- A missing note, invalid input or a storage failure comes back as a tool error that says what to do next (for example "Use list_notes to see the IDs of the notes that exist"). Nothing throws. The error messages are in `src/tools/errors.ts` and the schemas.
- There is no sign-in yet, so every caller sees every note. Step 4 makes notes per user.

## Where the notes are stored, and why not in memory

The notes are in a Workers KV namespace, `learn-mcp-step-02-notes`, bound as `NOTES` in `wrangler.jsonc`. All KV access goes through `src/notes/store.ts`.

Memory would fail once the server is online:

- **Many copies.** Cloudflare runs many copies of the Worker in many places, and calls can reach different copies. A note in one copy's memory doesn't exist in another.
- **Copies are thrown away.** Cloudflare can stop a copy at any time, including on every deploy, and its memory goes with it.
- **Shared module memory leaks data.** Everything a copy keeps at module level is shared by all the requests it handles.

KV is one store that every copy reads, and it survives deploys. It can take up to a minute to show a change in other regions, which is fine for notes. My ChatGPT test below showed the shared store working: ChatGPT listed a note that was created in Claude.

## How to run, test and deploy

From inside `step-02-tool-design/`:

```powershell
npm install
npm run dev         # local server at http://localhost:8787/mcp (local KV)
npm run typecheck   # wrangler types, then tsc for src and test
npm test            # Vitest in the Workers runtime: 3 files, 8 tests
npm run deploy      # deploys learn-mcp-step-02
```

The tests cover:
- create, list, get and delete
- newest-first order and paging
- the not-found errors
- 9 kinds of bad input, each with a message that says how to fix it
- a storage failure turned into a tool error
- 20 concurrent `create_note` calls kept apart and read back from KV

## My test results

**Claude** (`claude.png`)
- Claude picked `create_note`, `list_notes`, `get_note` and `delete_note` from normal sentences that didn't name any tool.
- With `delete_note` set to **Needs approval**, Claude deleted the note without asking while in Auto mode.
- With `delete_note` set to **Always ask**, Claude showed a confirmation with the note ID before deleting (`claude.png`).
- So `destructiveHint` is only a hint. Whether the user is asked depends on the client's permission setting, and a confirmation the server itself requires comes in step 16 (elicitation).

**ChatGPT** (`chatgpt.png`)
- ChatGPT created a note and listed notes.
- The list included a note created in Claude, which shows both clients use the same KV store.

## Tool design comparison

See [TOOL-DESIGN.md](TOOL-DESIGN.md): a deliberately bad version of `create_note` (`src/tools/bad-create-note.ts`, not registered on the server) compared with the real one.

## Reflection

<!-- Write three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own. -->

What I learned: I learned how to add, list, read and delete notes on my MCP server, stored in Cloudflare KV.

What was hard, and how I got past it: Claude deleted notes without asking me, even though delete was marked as destructive. I fixed it by setting the delete tool to "Always ask" in Claude's connector permissions.

What I'll learn next: Next I will learn Step 03, resources and prompts.
