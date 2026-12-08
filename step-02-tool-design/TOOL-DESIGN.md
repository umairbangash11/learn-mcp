# Bad tool versus good tool: `add` against `create_note`

The model never reads our code. It picks a tool and fills in its arguments only from the tool's name, description and input schema, and it learns about a failed call only from the error it gets back. Those four things decide whether the model uses a tool correctly.

- Good: [src/tools/create-note.ts](src/tools/create-note.ts), registered on the server.
- Bad: [src/tools/bad-create-note.ts](src/tools/bad-create-note.ts), deliberately **not** registered.

| | Bad: `add` | Good: `create_note` | Why the good one gets called correctly more often |
| --- | --- | --- | --- |
| **Name** | `add` | `create_note` | Some clients, claude.ai among them, search tool names for the user's words and show the model only the matches. "Log a note about Karachi Foods" matches `note`; `add` matches nothing in particular, or the wrong thing (add a product, add a user). |
| **Description** | None | What it saves, what it returns, when to use it ("log, record or note down") and what it never does (change an existing note) | With no description the model guesses from the name alone. The good description says when to use the tool and when not to. |
| **Input schema** | `data: any`, `type: string` (optional) | `account` 1–120 characters, `kind` one of five values, `text` 1–2,000 characters, all required and described | The model has to guess the shape of `data` (`customer`? `account`? `note`?), and a wrong guess still "works": the bad tool saves `account: "unknown"` and empty text. The good schema shows the exact fields, and anything else is rejected before it reaches storage. |
| **Kinds** | Any string; anything unknown silently becomes `other` | An enum: `call`, `meeting`, `email`, `visit`, `other` | The model sees the allowed values in the schema, so it picks one rather than inventing "phone call" or "lunch". |
| **Errors** | Throws `"bad input"`, an opaque failure | A tool error that says what's wrong and how to fix it, for example "kind must be one of: call, meeting, email, visit, other" | The model can fix the call and retry in one step, instead of giving up or telling the user something broke. |
| **Result** | `"ok"` | The saved note with its new ID, as text and as structured content | The model can refer to the note it made ("saved note `note_…`"), and can pass the ID to `get_note` or `delete_note`. |
| **Annotations** | None | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false` | With no hints, a client assumes the worst case and may ask for confirmation on every call. The hints also tell a client not to retry this tool blindly, since each call adds a note. |

**In short:** the bad tool leaves every decision to the model's guesses, and it fails silently (saving junk) or opaquely (throwing). The good tool states its contract in the name, description and schema, so most mistakes can't happen, and the few that do come back as a message the model can act on.

Prompt 7 checks this in Claude and ChatGPT with ordinary requests that don't name any tool.
