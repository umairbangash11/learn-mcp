import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA timezone name such as 'Asia/Karachi' or 'America/New_York'. Leave it out to get UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA timezone the time is shown in."),
  iso: z.string().describe("The current instant in ISO 8601, in UTC."),
  local: z.string().describe("The current date and time in that timezone, human-readable."),
});

/** Returns true if the runtime recognises `timezone` as an IANA zone. */
function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** Registers `get_time` on the server built for the current request. */
export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, in UTC or in a given IANA timezone. Use this when the user asks what time or date it is, here or somewhere else.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        // The answer changes every second, so calling it twice is not the same call.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone = "UTC" }) => {
      // A clear, recoverable error lets the model fix the input and retry.
      if (!isValidTimezone(timezone)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown IANA timezone '${timezone}'. Use a name like 'Asia/Karachi', 'Europe/London' or 'UTC'.`,
            },
          ],
        };
      }

      const now = new Date();
      const local = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      const result = { timezone, iso: now.toISOString(), local };

      return {
        content: [{ type: "text", text: `It is ${local} (${timezone}).` }],
        structuredContent: result,
      };
    },
  );
}
