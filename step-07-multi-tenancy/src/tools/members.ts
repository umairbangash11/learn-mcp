import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Company, createInvitation, removeFromOffice } from "../auth/members";
import { ROLE_LABELS, type Role } from "../auth/offices";
import type { TenantContext } from "../tenant/context";
import { forbidden, isToolError, toolError, withStorage } from "./errors";

const ROLE_NAMES = [ROLE_LABELS.member, ROLE_LABELS.admin] as const;

// Lower case, because Better Auth stores every address that way.
const email = z
  .string()
  .trim()
  .max(254, "email can be at most 254 characters.")
  .toLowerCase()
  .pipe(z.email("email must be a full email address, for example ola@example.com."));

const companiesOutput = z.object({
  companies: z.array(
    z.object({
      name: z.string(),
      role: z.enum(ROLE_NAMES).describe("The user's role in that company."),
      current: z.boolean().describe("true for the company this connection works in."),
    }),
  ),
});

/** Registers `list_my_companies`. It only lists: no tool can change the company a token speaks for. */
export function registerListMyCompanies(server: McpServer, ctx: TenantContext, list: () => Promise<Company[]>): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the user belongs to, with their role in each, and which one this connection works in. Use it when the user asks which company they are working in, or wants to work in another. This connection can't switch: to work in another company, the user disconnects this server and connects it again, and chooses the company then.",
      inputSchema: z.strictObject({}),
      outputSchema: companiesOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const companies = await withStorage("list_my_companies", ctx, "Couldn't list the companies because the office database didn't respond. Try again in a moment.", list);
      if (isToolError(companies)) return companies;
      const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
      const how = companies.length > 1 ? "\nTo work in another one, disconnect this server and connect it again, then choose that company." : "";
      return { content: [{ type: "text", text: `The user's companies:\n${lines.join("\n")}${how}` }], structuredContent: { companies } };
    },
  );
}

const inviteInput = z.strictObject({
  email: email.describe("The email address of the person to invite."),
  role: z
    .enum(ROLE_NAMES, { error: `role must be ${ROLE_NAMES.join(" or ")}.` })
    .default(ROLE_LABELS.member)
    .describe("bookkeeper (the default) can use the sales tools. partner can also change settings, and invite or remove people: use it only when the user says so."),
});

const inviteOutput = z.object({
  email: z.string(),
  role: z.enum(ROLE_NAMES),
  link: z.string().describe("The user must send this to the person themselves."),
  expiresInHours: z.number(),
});

/** Registers `invite_member`: partners only. */
export function registerInviteMember(
  server: McpServer,
  ctx: TenantContext,
  invite: (email: string, role: Role) => ReturnType<typeof createInvitation>,
  { origin, hours }: { origin: string; hours: number },
): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the office",
      description:
        "Make a link that lets one person join the user's own office, as a bookkeeper or a partner. Only partners may use this; it returns a 403 error for bookkeepers. Use it only when the user asks to invite someone, with the address they gave. This server sends no email: give the link to the user, who sends it themselves. Nobody joins until the person signs in with that address and accepts. Inviting the same person again makes their earlier link stop working.",
      inputSchema: inviteInput,
      outputSchema: inviteOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (ctx.role !== "admin") {
        return forbidden("only partners can invite people, and this user is a bookkeeper. Don't retry; tell the user to ask a partner in their office");
      }
      const made = await withStorage(
        "invite_member",
        ctx,
        "Couldn't make the invitation because the office database didn't respond. Try again in a moment.",
        () => invite(email, role === ROLE_LABELS.admin ? "admin" : "member"),
      );
      if (isToolError(made)) return made;
      if ("problem" in made) {
        return toolError(
          made.problem === "already a member"
            ? `${email} already belongs to this office, so no invitation was made. Use list_company_members to see their role.`
            : "This office has too many open invitations, so none was made. Older ones expire by themselves: try again tomorrow.",
        );
      }
      const link = `${origin}/invite/${made.id}`;
      return {
        content: [
          {
            type: "text",
            text: `Made an invitation for ${email} as a ${role}. Nothing was sent: the user must send this link themselves. It works for ${hours} hours, and only for an account with that email address:\n${link}\nThe server can't check email addresses yet, so Stockroom must confirm the person's address before they can accept.`,
          },
        ],
        structuredContent: { email, role, link, expiresInHours: hours },
      };
    },
  );
}

const removeOutput = z.object({ email: z.string(), name: z.string().describe("The person who was removed.") });

/** Registers `remove_member`: partners only. */
export function registerRemoveMember(
  server: McpServer,
  ctx: TenantContext,
  remove: (email: string) => ReturnType<typeof removeFromOffice>,
): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the office",
      description:
        "Remove one person from the user's own office. They lose access at once, also in apps that are already connected, and open invitations to or from them stop working. Only partners may use this; it returns a 403 error for bookkeepers. Use it only when the user asks to remove that person, and confirm the name and address with the user first. It can't remove the user themselves. It deletes no sales. To let the person back in, they must be invited again.",
      inputSchema: z.strictObject({ email: email.describe("The email address of the person to remove, as shown by list_company_members.") }),
      outputSchema: removeOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      if (ctx.role !== "admin") {
        return forbidden("only partners can remove people, and this user is a bookkeeper. Don't retry; tell the user to ask a partner in their office");
      }
      const removed = await withStorage(
        "remove_member",
        ctx,
        "Couldn't confirm that the person was removed, because the office database didn't respond. Call list_company_members to see whether they are still there, then try again.",
        () => remove(email),
      );
      if (isToolError(removed)) return removed;
      if ("problem" in removed) {
        return toolError(
          removed.problem === "yourself"
            ? "A partner can't remove themselves, so that the office always has a partner. Nothing was changed. Another partner can do it."
            : `Nobody with the address ${email} belongs to this office, so nothing was changed. Use list_company_members to find the right address.`,
        );
      }
      return {
        content: [{ type: "text", text: `Removed ${removed.name} <${email}> from the office. They can't use its data any more.` }],
        structuredContent: { email, name: removed.name },
      };
    },
  );
}
