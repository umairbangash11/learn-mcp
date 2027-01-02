import type { TenantContext } from "../tenant/context";
import { NoDatabaseForCompany } from "../tenant/router";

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

/**
 * The user isn't allowed to do this. Like HTTP 403, but as a tool error: the
 * token is fine, and the model should explain rather than sign in again.
 */
export function forbidden(reason: string): ToolErrorResult {
  return toolError(`403 Forbidden: ${reason}.`);
}

/**
 * Runs one storage operation. If it fails (an outage, or a query that takes too long), it logs the real error and whose call it was for you, and returns
 * `failure` for the model, which can't fix storage but can tell the user or retry.
 */
export async function withStorage<T>(
  tool: string,
  { orgId, userId, route, requestId }: TenantContext,
  failure: string,
  run: () => Promise<T>,
): Promise<T | ToolErrorResult> {
  try {
    return await run();
  } catch (error) {
    // The log is for you (Workers Logs); the model only needs to know what to do.
    console.error(`${tool}: storage failed`, { orgId, userId, tier: route.tier, requestId }, error);
    // Trying again can't help here, so don't let the model do that.
    if (error instanceof NoDatabaseForCompany) {
      return toolError("This company isn't connected to a sales database, so nothing was read or saved. Don't retry: tell the user to contact Stockroom.");
    }
    return toolError(failure);
  }
}

/** The usual message when Neon fails: what didn't happen, then what to do. */
export function databaseUnavailable(action: string): string {
  return `Couldn't ${action} because the sales database didn't respond. Try again in a moment.`;
}

export function isToolError(value: unknown): value is ToolErrorResult {
  return typeof value === "object" && value !== null && (value as { isError?: unknown }).isError === true;
}
