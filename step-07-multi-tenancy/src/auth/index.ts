import { env } from "cloudflare:workers";
import { registerCompany } from "../tenant/router";
import { type Auth, createAuth } from "./create-auth";

/**
 * Call this once per request. On Workers, a database call started by one
 * request can't be awaited by another, so an instance shared at module level
 * can leave later requests hanging.
 */
export function getAuth(): Auth {
  return createAuth({
    database: env.DB,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    registerCompany,
  });
}
