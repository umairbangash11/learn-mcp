import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, memberAc } from "better-auth/plugins/organization/access";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { findMembership, listMemberships } from "./companies";

/**
 * Builds the Better Auth instance: the OAuth authorization server that Claude
 * and ChatGPT sign users in through, plus users, sessions and companies.
 *
 * This file never imports `cloudflare:workers`, so Better Auth's CLI can load
 * it in Node to generate the database schema (see scripts/auth-schema.ts).
 * The Worker builds the real instance in ./instance.ts.
 */

/**
 * The scopes a client may ask for. The first four are standard OpenID Connect
 * ones (who you are, and a refresh token so you stay connected); `notes` is
 * this server's own scope: permission to use the notes tools. Roles, not
 * scopes, decide what each person may do (choice 5a).
 */
export const SCOPES = ["openid", "profile", "email", "offline_access", "notes"];

/**
 * The access-token claim that carries the company chosen at sign-in. It's a
 * namespaced (URL-shaped) name so it can't clash with a standard claim. The
 * `.example` domain is reserved, so it can never belong to anyone real.
 */
export const ORG_CLAIM = "https://stockroom.example/org_id";

/** Pages the Worker serves for the sign-in flow (see ./pages.ts). */
export const PAGES = { signIn: "/sign-in", chooseCompany: "/choose-company", consent: "/consent" } as const;

/**
 * Who may do what inside a company. We keep only two of Better Auth's default
 * roles, with their default permissions: an admin manages members and
 * invitations; a member doesn't. Leaving "owner" out means nobody can be made
 * one through the API.
 */
const accessControl = createAccessControl(defaultStatements);
const roles = {
  admin: accessControl.newRole(adminAc.statements),
  member: accessControl.newRole(memberAc.statements),
};

export interface AuthConfig {
  /** The D1 binding. Undefined only when the CLI loads this file to generate the schema. */
  db: D1Database | undefined;
  /**
   * Only for schema generation: a stand-in database for Better Auth to inspect
   * when there is no D1 binding (the CLI runs in Node). The Worker never sets it.
   */
  schemaDatabase?: BetterAuthOptions["database"];
  /** This Worker's origin, e.g. http://localhost:8787 or https://learn-mcp-step-04.<you>.workers.dev */
  baseURL: string;
  /** Signs cookies and the OAuth query; from .dev.vars locally, a Wrangler secret when deployed. */
  secret: string;
}

export function createAuth({ db, schemaDatabase, baseURL, secret }: AuthConfig) {
  // The MCP endpoint is the "protected resource": access tokens are issued for
  // exactly this URL (their audience), and /mcp only accepts tokens for it.
  const resource = `${baseURL}/mcp`;

  function requireDb(): D1Database {
    if (!db) throw new Error("The auth database (AUTH_DB) is not bound.");
    return db;
  }

  /**
   * Which company this sign-in is for: the one the user picked on the
   * choose-company page (their session's active company), or their only
   * company if they have just one. Always checked against the member table.
   */
  async function chosenCompany(userId: string, activeOrgId: unknown): Promise<string> {
    const memberships = await listMemberships(requireDb(), userId);
    if (typeof activeOrgId === "string" && memberships.some((m) => m.orgId === activeOrgId)) return activeOrgId;
    if (memberships.length === 1) return memberships[0]!.orgId;
    throw new APIError("FORBIDDEN", { message: "Choose a company you belong to before connecting." });
  }

  const auth = betterAuth({
    appName: "Stockroom notes",
    baseURL,
    // Better Auth's own routes (sign-in, OAuth endpoints, JWKS) live under /api/auth.
    basePath: "/api/auth",
    secret,
    // Better Auth recognises a D1 binding and talks to it directly; no extra adapter package.
    database: db ?? schemaDatabase,

    // Choice 2a: people sign in with an email and password. No email
    // verification yet: this is a bootcamp server, and later steps can add it.
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // The JWT plugin's /token endpoint hands out a JWT for a browser session.
    // An MCP server must only accept OAuth access tokens, so we switch it off
    // and stop the plugin adding a session JWT to response headers (below).
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Runs each time someone signs in (or signs up, which signs them in).
          // Every user belongs to a company: on their first sign-in they get a
          // personal one, with them as its admin. Then the session starts in
          // their first company, so a user with one company never sees the
          // choose-company page. (A user-created hook would be too late: Better
          // Auth runs it after the first session already exists.)
          before: async (session) => {
            let [first] = await listMemberships(requireDb(), session.userId);
            if (!first) {
              await createPersonalCompany(session.userId);
              [first] = await listMemberships(requireDb(), session.userId);
            }
            return { data: { ...session, activeOrganizationId: first?.orgId ?? null } };
          },
        },
      },
    },

    plugins: [
      organization({
        // Two roles only: admin and member (see `roles` above).
        ac: accessControl,
        roles,
        // Whoever creates a company is its admin.
        creatorRole: "admin",
        // People don't create extra companies from the API yet; only the
        // sign-up hook does (it runs as the system, so this doesn't block it).
        allowUserToCreateOrganization: false,
        // Deleting a company would orphan its data; not something to allow casually.
        disableOrganizationDeletion: true,
      }),

      // Signs access tokens as JWTs and publishes the public keys (JWKS), so
      // /mcp can verify a token without a database lookup.
      jwt({ disableSettingJwtHeader: true }),

      // mcp() IS the OAuth 2.1 authorization server (it is built on
      // oauthProvider, which must not be added a second time).
      mcp({
        resource,
        // Where the authorization endpoint sends someone who isn't signed in,
        // and where it asks them to approve the client.
        loginPage: PAGES.signIn,
        consentPage: PAGES.consent,
        scopes: SCOPES,
        // Only a person signing in (authorization code + PKCE) and staying
        // signed in (refresh token). No client_credentials: every token must
        // belong to a user in a company, never to a machine acting alone.
        grantTypes: ["authorization_code", "refresh_token"],
        // Choice 1a: after signing in, a user with more than one company picks
        // which company this connection is for. The pick is stored with the
        // consent (as its reference ID) and copied into every access token.
        postLogin: {
          page: PAGES.chooseCompany,
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const memberships = await listMemberships(requireDb(), user.id);
            if (memberships.length <= 1) return false;
            // Coming back from the picker doesn't prove a pick was made, so
            // check the session's active company is really one of theirs.
            const picked = memberships.some((m) => m.orgId === session.activeOrganizationId);
            return !(isContinuation && picked);
          },
          consentReferenceId: async ({ user, session }) => chosenCompany(user.id, session.activeOrganizationId),
        },
        // Runs every time a token is issued or refreshed: re-check the user is
        // still in the company before putting it in the token.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId) throw new APIError("FORBIDDEN", { message: "No company was chosen for this connection." });
          const membership = await findMembership(requireDb(), user.id, referenceId);
          if (!membership) throw new APIError("FORBIDDEN", { message: "You are no longer a member of that company." });
          return { [ORG_CLAIM]: referenceId };
        },
        // Choice 3a: Dynamic Client Registration stays on as the fallback the
        // spec still allows. Clients register without credentials, as MCP
        // clients do; CIMD (below) is preferred whenever a client supports it.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // A refresh token works once. mcp() defaults to a 30-second reuse
        // window; 0 means a stolen, already-used refresh token is useless.
        refreshTokenReuseInterval: 0,
      }),

      // Client ID Metadata Documents: a client's ID is an HTTPS URL to a JSON
      // document describing it. Choice 4a: any HTTPS client may connect, and
      // every fetch goes through our hardened Workers fetcher.
      cimd({
        fetchClientMetadataResource,
        // MCP 2026-07-28 pins CIMD draft-00, which requires client_name and redirect_uris.
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  // Declared with an explicit return type so TypeScript doesn't need `auth`'s
  // type to work out this function's (it's used inside auth's own options).
  async function createPersonalCompany(userId: string): Promise<void> {
    const user = await requireDb().prepare('SELECT "name" FROM "user" WHERE "id" = ?').bind(userId).first<{ name: string }>();
    await auth.api.createOrganization({
      body: {
        name: `${user?.name || "My"} company`,
        // Slugs must be unique; the user ID makes this one so.
        slug: `personal-${userId.toLowerCase()}`,
        // Server-side call with no session: Better Auth treats it as a system
        // action for this user, who becomes the company's admin (creatorRole).
        userId,
      },
    });
  }

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
