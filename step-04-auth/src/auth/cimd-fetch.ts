import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * The network transport the CIMD plugin uses to fetch a client's metadata
 * document (its `client_id` URL, such as https://chatgpt.com/oauth/client.json)
 * and any `jwks_uri` that document names.
 *
 * Why we write our own: a client chooses these URLs, so a careless fetch would
 * let anyone make our server request whatever they like (server-side request
 * forgery). Better Auth ships a hardened fetcher for Node only
 * (`@better-auth/cimd/node`); it says Workers must bring their own.
 *
 * What a Worker can and can't do: Workers have no DNS API, so we can't resolve
 * a host once and pin the address the way the Node fetcher does. What protects
 * a deployed Worker instead is that its outbound requests leave from
 * Cloudflare's network, which can't reach private addresses (10.x, 192.168.x,
 * 169.254.x and so on). Under `wrangler dev` the fetch leaves from YOUR machine,
 * so the name checks below matter most there.
 *
 * The rules:
 * - HTTPS only.
 * - No IP-address hosts and no local-only names (localhost, *.local, ...).
 * - Never follow a redirect: 301, 302, 303, 307 and 308 are refused, because a
 *   redirect could send us somewhere the checks above never saw. 304 Not
 *   Modified is NOT a redirect: the plugin revalidates a cached document with
 *   If-None-Match, and a 304 means "your copy is still good", so it passes.
 * - A time limit and a size limit, so a slow or huge answer can't tie us up.
 */

const TIMEOUT_MS = 5_000;
// A metadata document or key set is a few KB; 64 KB is generous.
const MAX_BYTES = 64 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const LOCAL_NAME_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".test", ".invalid"];

export class CimdFetchError extends Error {
  override name = "CimdFetchError";
}

/** Throws unless the URL is an HTTPS URL on a public host name. */
export function assertPublicHttpsUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CimdFetchError("Client metadata URL is not a valid URL.");
  }
  if (url.protocol !== "https:") throw new CimdFetchError("Client metadata must be fetched over HTTPS.");
  if (url.username || url.password) throw new CimdFetchError("Client metadata URLs may not contain credentials.");

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // An IPv6 literal keeps its brackets in `hostname`; an IPv4 literal is four numbers.
  const isIpLiteral = host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  if (isIpLiteral) throw new CimdFetchError("Client metadata URLs must use a host name, not an IP address.");
  if (host === "localhost" || !host.includes(".") || LOCAL_NAME_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new CimdFetchError("Client metadata URLs must be on a public host.");
  }
  return url;
}

/** Reads at most MAX_BYTES of the body, so a huge or never-ending answer is cut off. */
async function readCapped(response: Response): Promise<ArrayBuffer> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) {
    await response.body?.cancel();
    throw new CimdFetchError("Client metadata response is too large.");
  }
  const reader = response.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new CimdFetchError("Client metadata response is too large.");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const raw = input instanceof Request ? input.url : input.toString();
  const url = assertPublicHttpsUrl(raw);

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  // Say who we are and what we want; some hosts turn away requests that don't.
  const headers = new Headers(init?.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  if (!headers.has("User-Agent")) headers.set("User-Agent", "learn-mcp-step-04 (OAuth client metadata fetcher)");
  const response = await fetch(url, { ...init, headers, redirect: "manual", signal });

  if (REDIRECT_STATUSES.has(response.status)) {
    await response.body?.cancel();
    throw new CimdFetchError(`Client metadata fetch was redirected (HTTP ${response.status}); redirects are refused.`);
  }
  // 304 has no body by definition: hand it straight back so the cached copy is reused.
  if (response.status === 304) return response;

  const body = await readCapped(response);
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};
