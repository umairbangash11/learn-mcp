import type { Caller } from "../auth/caller";

/**
 * Tool errors the model can act on. A tool never throws: it returns
 * `isError: true` with a message that says what went wrong and what to do
 * next, so the model can fix its call or tell the user, instead of the client
 * showing an opaque failure.
 *
 * Invalid input never reaches these: the SDK checks every call against the
 * tool's Zod schema first and returns the schema's message as a tool error.
 */

export interface ToolErrorResult {
  [key: string]: unknown;
  isError: true;
  content: { type: "text"; text: string }[];
}

export function toolError(message: string): ToolErrorResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function noteNotFound(id: string, consequence = ""): ToolErrorResult {
  return toolError(
    `There is no note with ID ${id}${consequence}. It may have been deleted, or the ID may be mistyped. Use list_notes to see the IDs of the user's own notes.`,
  );
}

/**
 * The user isn't allowed to do this. Like HTTP 403, but as a tool error: the
 * token is fine, and the model should explain rather than sign in again.
 */
export function forbidden(reason: string): ToolErrorResult {
  return toolError(`403 Forbidden: ${reason}.`);
}

/**
 * Runs one storage operation. If it fails (an outage, or the free plan's daily
 * write limit), it logs the real error and whose call it was for you, and returns
 * `failure` for the model, which can't fix storage but can tell the user or retry.
 */
export async function withStorage<T>(
  tool: string,
  { orgId, userId }: Caller,
  failure: string,
  run: () => Promise<T>,
): Promise<T | ToolErrorResult> {
  try {
    return await run();
  } catch (error) {
    // The log is for you (Workers Logs); the model only needs to know what to do.
    console.error(`${tool}: storage failed`, { orgId, userId }, error);
    return toolError(failure);
  }
}

/** The usual message when storage fails: what didn't happen, then what to do. */
export function storageUnavailable(action: string, next = "Try again in a moment."): string {
  return `Couldn't ${action} because the notes storage didn't respond. ${next}`;
}

export function isToolError(value: unknown): value is ToolErrorResult {
  return typeof value === "object" && value !== null && (value as { isError?: unknown }).isError === true;
}
