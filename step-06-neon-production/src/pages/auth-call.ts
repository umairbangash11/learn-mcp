import type { Auth } from "../auth/create-auth";

/** The parts of Better Auth's JSON answers the pages use. */
interface AuthReply {
  /** Where to send the browser next, when the answer continues an OAuth sign-in. */
  url?: string;
  id?: string;
  message?: string;
  error_description?: string;
}

export interface AuthResult {
  ok: boolean;
  data: AuthReply;
  /** Set-Cookie headers that have to reach the browser. */
  cookies: string[];
}

const FORWARDED_HEADERS = ["cookie", "origin", "user-agent", "cf-connecting-ip"];

/**
 * Calls a Better Auth endpoint from one of our own pages. It goes through
 * `auth.handler`, not `auth.api`, because only the handler applies the rate
 * limit that slows down password guessing.
 */
export async function callAuth(auth: Auth, request: Request, path: string, body: object): Promise<AuthResult> {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json" });
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const { baseURL } = await auth.$context;
  const response = await auth.handler(
    new Request(`${baseURL}${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  );
  const data = ((await response.json().catch(() => null)) ?? {}) as AuthReply;
  return { ok: response.ok, data, cookies: response.headers.getSetCookie() };
}

export function messageOf({ data }: AuthResult): string {
  return data.message ?? data.error_description ?? "Something went wrong. Please try again.";
}

/** 303 makes the browser follow a submitted form with a GET. */
export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}
