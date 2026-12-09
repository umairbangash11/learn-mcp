import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { NOTE_ID_PATTERN, type NotesStore } from "../notes/store";

/** How many notes resources/list returns: the newest ones. The tools page through the rest. */
const LIST_LIMIT = 50;

export function noteUri(id: string): string {
  return `note://${id}`;
}

/**
 * Publishes every note as a resource at `note://{id}`. A resource is data the
 * app or user chooses to attach to the chat (the model doesn't pick it, as it
 * picks a tool), so its title and description are written for a person
 * scanning a list.
 */
export function registerNoteResources(server: McpServer, store: NotesStore): void {
  const template = new ResourceTemplate("note://{id}", {
    // resources/list: the newest notes, so a person can pick one to attach.
    list: async () => {
      const { notes } = await store.list(LIST_LIMIT);
      return {
        resources: notes.map((note) => ({
          uri: noteUri(note.id),
          name: note.id,
          title: `${note.account}: ${note.kind}, ${note.createdAt.slice(0, 10)}`,
          description: note.preview,
          mimeType: "text/markdown",
        })),
      };
    },
  });

  server.registerResource(
    "note",
    template,
    {
      title: "Account note",
      description: "One sales rep's note about a customer account: the account, kind of contact, date and full text.",
      mimeType: "text/markdown",
      // Notes change whenever someone adds or deletes one, and step 4 makes
      // them per user, so no cache may keep or share a copy.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    // resources/read: the note's full text.
    async (uri, variables) => {
      const id = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      // Check the ID before touching KV, so a made-up URI never builds a key.
      if (!id || !NOTE_ID_PATTERN.test(id)) {
        throw new ResourceNotFoundError(uri.href, `${uri.href} isn't a note URI. Note URIs look like note://note_8264821975328_3fa9c2d1.`);
      }
      const note = await store.get(id);
      if (!note) {
        throw new ResourceNotFoundError(uri.href, `There is no note at ${uri.href}. It may have been deleted.`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: `# ${note.account}\n\n${note.kind}, ${note.createdAt}\n\n${note.text}`,
          },
        ],
      };
    },
  );
}
