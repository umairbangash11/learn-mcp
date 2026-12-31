/**
 * A workers.dev address also answers plain http://, where anyone on the same
 * network could read a password or a token. When this server's own address is
 * https, send browsers there and refuse everything else. Returns nothing when
 * the request may go on, as it does for `cf dev` on http://localhost.
 */
export function refuseHttp(request: Request, baseURL: string): Response | undefined {
  const url = new URL(request.url);
  if (url.protocol === "https:" || new URL(baseURL).protocol !== "https:") return undefined;
  if (request.method === "GET" || request.method === "HEAD") {
    url.protocol = "https:";
    return Response.redirect(url.href, 308);
  }
  // Not redirected: whatever this request carried was already sent unprotected,
  // and a redirect would hide that mistake.
  return new Response("Use https://", { status: 403 });
}
