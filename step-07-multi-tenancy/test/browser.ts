import { exports } from "cloudflare:workers";

export const ORIGIN = "http://localhost";

let browsers = 0;

/** A tiny browser: keeps cookies, submits forms, and stops at each redirect. */
export class Browser {
  private readonly cookies = new Map<string, string>();
  /** Each browser gets its own address, so one test can't use up another's rate limit. */
  private readonly ip = `203.0.113.${++browsers}`;

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    headers.set("cf-connecting-ip", this.ip);
    const response = await exports.default.fetch(new URL(path, ORIGIN).href, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const split = pair.indexOf("=");
      this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return response;
  }

  submit(path: string, fields: Record<string, string>, origin = ORIGIN): Promise<Response> {
    return this.request(path, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields) });
  }

  signUp(name: string, email: string, query = ""): Promise<Response> {
    return this.submit(`/sign-up${query}`, { name, email, password: "correct horse battery" });
  }
}

/** The address a redirect points to. Fails the test when the response isn't one. */
export function locationOf(response: Response): URL {
  const location = response.headers.get("Location");
  if (!location) throw new Error(`Expected a redirect, got HTTP ${response.status}`);
  return new URL(location, ORIGIN);
}
