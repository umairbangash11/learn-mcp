import { isAPIError } from "better-auth/api";
import type { Auth } from "../auth/create-auth";
import { consent, selectOffice, signIn, signUp } from "./connect";
import { html, page } from "./html";
import { invitation, office } from "./office";

type PageHandler = (auth: Auth, request: Request, url: URL) => Promise<Response>;

const PAGES: Record<string, PageHandler> = {
  "/sign-in": signIn,
  "/sign-up": signUp,
  "/select-office": selectOffice,
  "/consent": consent,
  "/office": office,
};

export function findPage(pathname: string): PageHandler | undefined {
  return pathname.startsWith("/invite/") ? invitation : PAGES[pathname];
}

export async function servePage(handler: PageHandler, auth: Auth, request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "POST") {
    // Browsers say which site a form was sent from. Refuse every other site, so
    // it can't submit our forms with the person's cookies.
    if (request.headers.get("Origin") !== new URL((await auth.$context).baseURL).origin) {
      return page("Not allowed", html`<p>This form was sent from another site.</p>`, 403);
    }
  } else if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  }
  try {
    return await handler(auth, request, url);
  } catch (error) {
    // Better Auth refused, for example because the app is unknown. Anything else is a bug.
    if (!isAPIError(error)) throw error;
    return page("That didn't work", html`<p>${error.message}</p>`, error.statusCode);
  }
}
