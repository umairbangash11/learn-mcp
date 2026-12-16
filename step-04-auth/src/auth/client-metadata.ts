/**
 * Client ID Metadata Documents (CIMD): an AI app's client_id is the URL of a
 * small JSON document describing the app, and our sign-in server fetches it.
 * The address comes from whoever calls us, so fetching it carelessly would let
 * a stranger point our server at private addresses (SSRF).
 *
 * Better Auth ships a safe fetcher for Node only. A Worker can't pin the IP
 * address it connects to, so instead of fetching any address, we only accept
 * documents from hosts we have chosen. That is stricter, but not equivalent:
 * add a host here only after checking who runs it.
 */
const APPROVED_HOSTS: ReadonlySet<string> = new Set([
  "claude.ai", // claude.ai, Claude Desktop and Claude Code
  "chatgpt.com", // ChatGPT
]);

const TIMEOUT_MS = 5_000;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** True for an https URL on an approved host, with no credentials or unusual port. */
export function isApprovedMetadataUrl(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    APPROVED_HOSTS.has(url.hostname)
  );
}

/** Fetches a client's metadata document, or the public keys it names (`jwks_uri`). */
export async function fetchClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // Workers reject redirect: "error", so ask for the redirect itself and refuse it below.
  const request = new Request(input, { ...init, redirect: "manual" });
  if (!isApprovedMetadataUrl(request.url)) {
    throw new TypeError("Client metadata may only be fetched over https from an approved host.");
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(request, { signal });
  // A redirect could lead anywhere, so it is refused rather than followed. 304
  // is not a redirect: it answers If-None-Match, so it has to get through.
  if (REDIRECTS.has(response.status)) {
    await response.body?.cancel();
    throw new TypeError(`Client metadata must not redirect (HTTP ${response.status}).`);
  }
  return response;
}
