import { env } from "cloudflare:workers";
import { type Auth, createAuth } from "./create-auth";

/**
 * The Worker's Better Auth instance. It is built on first use, not at import,
 * and holds only configuration (the database binding, URL and secret), never
 * request data, so one instance is safe to share across requests. Users,
 * sessions and tokens all live in D1.
 */
let instance: Auth | undefined;

export function getAuth(): Auth {
  if (!env.BETTER_AUTH_URL || !env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_URL and BETTER_AUTH_SECRET must be set (.dev.vars locally, Wrangler secrets when deployed).");
  }
  instance ??= createAuth({ db: env.AUTH_DB, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET });
  return instance;
}
