/** A piece of HTML that is already safe to put in a page. */
export class Html {
  constructor(readonly value: string) {}
}

type Value = string | Html | Html[] | false | undefined;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function render(value: Value): string {
  if (value === undefined || value === false) return "";
  if (value instanceof Html) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/**
 * Builds HTML and escapes every plain string put into it. Names come from
 * people and from AI apps, so "U & K Regnskap AS" must show as typed, and a
 * name containing <script> must never run.
 */
export function html(strings: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(strings.reduce((out, part, i) => out + part + (i < values.length ? render(values[i]) : ""), ""));
}

const STYLES = `
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
  section { border-top: 1px solid #8886; margin-top: 2rem; }
  label { display: block; margin: 1rem 0; }
  input:not([type=radio]), select { display: block; box-sizing: border-box; width: 100%; padding: .5rem; font: inherit; }
  button { padding: .5rem 1rem; font: inherit; margin-right: .5rem; }
  code { overflow-wrap: anywhere; }
  .error { border-left: 4px solid #c33; padding-left: .75rem; }
`;

export function page(title: string, body: Html, status = 200): Response {
  const nonce = crypto.randomUUID();
  const document = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">${new Html(STYLES)}</style>
</head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>`;
  return new Response(document.value, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // No scripts at all, and no other site may show these pages in a frame,
      // so nobody can trick a person into clicking Allow. There is no
      // form-action rule because Chrome would apply it to the redirect after
      // Allow too, and block the way back to Claude or ChatGPT.
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      // The address can hold an invitation or a sign-in request: don't send it to other sites.
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      // Browsers remember for a year to use https here, even if someone types http.
      "Strict-Transport-Security": "max-age=31536000",
    },
  });
}

export function errorText(message: string | undefined): Html | false {
  return message ? html`<p class="error" role="alert">${message}</p>` : false;
}
