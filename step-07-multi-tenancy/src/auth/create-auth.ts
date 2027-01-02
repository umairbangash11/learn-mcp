import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { type AuthContext, type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isApprovedMetadataUrl } from "./client-metadata";
import { INVITATION_HOURS } from "./members";
import { contextOf, createPersonalOffice, isMember, listMemberships } from "./offices";

/** The token claim that carries the office the user chose when they connected. */
export const ORG_CLAIM = "urn:learn-mcp:org_id";

/** The permission a token needs before /mcp accepts it. */
export const MCP_SCOPE = "mcp:tools";

/** What a client asks for: use the MCP tools, and stay signed in (a refresh token). */
export const SCOPES = [MCP_SCOPE, "offline_access"];

export interface AuthConfig {
  /** D1 in the Worker; an empty SQLite database when the CLI generates the schema. */
  database: BetterAuthOptions["database"];
  /** This Worker's own address, with no path: https://learn-mcp-step-07.<you>.workers.dev */
  baseURL: string;
  secret: string;
  /** Called for each new office, before anyone can use it. If it fails, the next sign-in tries again. */
  registerCompany: (orgId: string) => Promise<void>;
}

/** The address tokens are made for. It must match the URL people connect to. */
export function mcpResource(baseURL: string): string {
  return new URL("/mcp", baseURL).href;
}

/**
 * Better Auth accepts a short secret, and the placeholder in .dev.vars.example
 * is public. With either, anyone could forge a session, so refuse to start.
 */
function checkSecret(secret: string | undefined): void {
  if (!secret || secret.length < 32 || secret.startsWith("replace-with-")) {
    throw new Error("BETTER_AUTH_SECRET is missing or too weak: set it to at least 32 random characters.");
  }
}

/**
 * Builds the sign-in server. No import here needs the Workers runtime, so the
 * `auth` CLI can load the same options in Node to generate the D1 schema.
 */
export function createAuth({ database, baseURL, secret, registerCompany }: AuthConfig) {
  checkSecret(secret);

  // The callbacks below run later, during a request, when `auth` exists.
  const context = (): Promise<AuthContext> => contextOf(auth);

  const auth = betterAuth({
    appName: "Sales assistant",
    // Where users, sessions, offices, OAuth clients and signing keys are stored.
    database,
    // The public address. Better Auth builds the issuer, cookies and links from it.
    baseURL,
    // Signs cookies and encrypts the private signing key stored in D1.
    secret,

    // Sign-in method. There is no email service yet, so a new address is never verified
    // by itself. We confirm one by hand with `npm run auth:verify`.
    emailAndPassword: { enabled: true, minPasswordLength: 12 },

    // jwt() can also hand out session tokens signed with the same key as access
    // tokens. Clients must get tokens from /oauth2/token only, so this is off.
    disabledPaths: ["/token"],

    // Counted in D1, because each copy of the Worker has its own memory.
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      // Cloudflare sets this header itself, so a caller can't fake an address.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    databaseHooks: {
      session: {
        create: {
          // Runs at every sign-in. The first one creates the personal office.
          // With one office there is nothing to choose, so it becomes the active
          // one; with several, the office page asks.
          before: async (session) => {
            const ctx = await context();
            const offices = await listMemberships(ctx, session.userId);
            let only: string | undefined;
            if (offices.length === 0) only = await createPersonalOffice(ctx, session.userId, registerCompany);
            else if (offices.length === 1) only = offices[0]?.organizationId;
            return { data: { ...session, activeOrganizationId: only ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens, and publishes the public keys at /api/auth/jwks.
      // The header option stops it adding a session token to other responses.
      jwt({ disableSettingJwtHeader: true }),

      organization({
        // Whoever creates an office is its partner (the default is "owner",
        // a third role we don't use).
        creatorRole: "admin",
        // Anyone can type any address when signing up, so a matching one proves nothing.
        // Only an account whose address was verified can see or accept an invitation.
        requireEmailVerificationOnInvitation: true,
        invitationExpiresIn: 60 * 60 * INVITATION_HOURS, // in seconds
        // Inviting someone again makes the earlier link stop working.
        cancelPendingInvitationsOnReInvite: true,
      }),

      // The OAuth server itself. Don't add oauthProvider(): this already is one.
      mcp({
        // Tokens are made for this address only, and /mcp will refuse others.
        resource: mcpResource(baseURL),
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: SCOPES,
        // People sign in; no machine gets a token without one.
        grantTypes: ["authorization_code", "refresh_token"],
        // A used refresh token never works again. (mcp()'s default allows 30 seconds.)
        refreshTokenReuseInterval: 0,

        // Dynamic Client Registration: the fallback for clients without a
        // metadata document. Anyone can register, so the consent page shows
        // where the answer is sent, and registration is rate limited.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Lets desktop apps that omit their type use a localhost redirect.
        clientRegistrationDefaultApplicationType: "infer",

        // The step between sign-in and consent: choosing the office.
        postLogin: {
          page: "/select-office",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const offices = await listMemberships(await context(), user.id);
            const chosen = offices.some((o) => o.organizationId === session.activeOrganizationId);
            return !chosen || (!isContinuation && offices.length > 1);
          },
          // Ties the consent, and every token that follows, to that office.
          consentReferenceId: async ({ user, session }) => {
            const orgId = session?.activeOrganizationId;
            if (!user || typeof orgId !== "string" || !(await isMember(await context(), user.id, orgId))) {
              throw new APIError("FORBIDDEN", { message: "Choose an office you belong to." });
            }
            return orgId;
          },
        },

        // Runs for every token, refreshes included, so someone who left the
        // office can't renew. The role is left out on purpose: it can change
        // while a token is valid, so it's read from the database on each call.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await isMember(await context(), user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "You no longer belong to this office. Connect again to choose another.",
            });
          }
          return { [ORG_CLAIM]: referenceId };
        },
      }),

      // Client ID Metadata Documents: how Claude and ChatGPT identify themselves.
      cimd({
        fetchClientMetadataResource: fetchClientMetadata,
        isMetadataDocumentUrlAllowed: (url) => isApprovedMetadataUrl(String(url)),
        // The rules the 2026-07-28 MCP spec sets for these documents.
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
