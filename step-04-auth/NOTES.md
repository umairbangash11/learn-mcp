https://learn-mcp-step-04.umairbangash.workers.dev/mcp

# Step 04 notes: sign-in, offices and private notes

The step 3 notes server now needs sign-in. When someone connects it in Claude or ChatGPT, they sign in, choose their office and click Allow. After that, every tool call knows who is calling, for which office, and with which role.

## My version: a Norwegian accounting office

I built it for an accounting office, **U & K Regnskap AS**, instead of a sales team.

| In the bootcamp | In my version |
| --- | --- |
| Company | Accounting office |
| `admin` | **Partner** |
| `member` | **Bookkeeper** |
| Notes about customer accounts | Notes about the office's clients (the field is `client`) |
| Kinds: call, meeting, email, visit | Kinds: `invoice`, `bank_receipt`, `reconciliation`, `other` |

| | Bookkeeper | Partner |
| --- | --- | --- |
| Add, read, list and delete their own notes | Yes | Yes |
| See another person's notes | No | No |
| See the office's staff list (`list_company_members`) | No, a 403 error | Yes |
| Rename the office and create invite links | No | Yes |

A partner can't read a bookkeeper's notes either. The first sign-in creates a personal office with that person as partner. The partner can rename it and send an invite link by hand.

## How it works

1. **No token:** `/mcp` answers 401 and says where the sign-in server is. That is what makes Claude and ChatGPT start the sign-in.
2. **Token check:** the signature, issuer, expiry, audience (made for this server) and the `mcp:tools` permission are checked on every request.
3. **Who is calling:** the user and office come from the token, never from a tool argument. The role is read from the database on every request, so a demotion or removal counts on the next call.
4. **Private notes:** every key in Workers KV is `org:<orgId>:user:<userId>:note:<noteId>`. Someone else's note can't be reached, so the answer is "there is no note", not "not allowed".

The main files are `src/auth/create-auth.ts` (sign-in settings), `src/auth/protect-mcp.ts` (token check), `src/auth/caller.ts` (who is calling), `src/notes/store.ts` (keys) and `src/pages/` (the pages people see).

## My decisions and why

- **Email and password sign-in.** It is the simplest choice and needs no other company's login. The cost: there is no "forgot password" yet, because there is no email service.
- **CIMD first, DCR as the fallback.** With CIMD (Client ID Metadata Documents), an app's ID is a web address that describes it, so the server knows it is really `claude.ai` or `chatgpt.com`. Both use CIMD here. DCR (Dynamic Client Registration) lets any app register itself under any name, so it is only for apps that can't do CIMD.
- **CIMD only for approved sites.** Only `claude.ai` and `chatgpt.com` are accepted, because a Worker can't fully check where an unknown address leads.
- **D1 for sign-in data only.** Users, sessions, offices and tokens are in D1. The notes are in Workers KV, and business data moves to Neon from step 5.
- **An Asia-Pacific database is fine for test data only.** My D1 database is in the APAC region, and KV keeps copies in many places. Everything in it is made up. For real Norwegian clients I would keep both the sign-in data and the notes in the EU because of GDPR. That means a new database, and storage where I can choose the region. The location is only one part of GDPR.
- **`invoice`, not `faktura`.** I first planned the Norwegian word, then changed it so everyone can read it.
- **`delete_note` stays,** but only for your own notes, and it is marked destructive so the app can ask first.

## Who did what

**Claude built** the code, the sign-in pages, the database migration and the automated tests, and ran the deploy after I approved it. It also did the security review and fixed what it found.

**I decided** the accounting-office idea, what partners and bookkeepers may do, the note fields and kinds, and the wording changes. For the sign-in method, the personal office, the invite page and the test office name, Claude gave me options with a recommendation, and I chose. CIMD, DCR as the fallback, and D1 for sign-in data came from the bootcamp's instructions.

**I did myself:** created the secrets in my own terminal so Claude never saw them, approved the live database change and the deploys, reviewed and committed the code, and tested the live server in Claude and ChatGPT.

## What I tested myself

On the live server, with a partner account and a bookkeeper account:

| Test | Result |
| --- | --- |
| Partner lists notes in Claude | Only the partner's own notes |
| Partner asks who works in the office | The staff list, with roles |
| Bookkeeper lists notes in Claude | None of the partner's notes |
| Bookkeeper asks for the staff list | 403: only partners can see it |
| Bookkeeper asks for a partner's note by its exact ID | "Not found" |
| Sign in from ChatGPT and save notes | Worked |

### Screenshots

- `claude.png`: signed in and using my notes in Claude.
- `chatgpt.png`: signed in and listed my notes in ChatGPT.

## Automated tests

On 2026-12-21 the typecheck and all 62 tests in 10 files passed. They sign in through the real pages and use real tokens. The new ones for this step:

| Test file | What it covers |
| --- | --- |
| `test/auth.test.ts` | Discovery, sign-up, invites, choosing an office, consent, CIMD |
| `test/protect-mcp.test.ts` | Missing, forged and expired tokens; role changes and removal |
| `test/isolation.test.ts` | One user can't reach another's notes; bookkeepers can't list staff |
| `test/security.test.ts` | Redirects, weak secrets, plain `http://`, CORS |

To check that the isolation tests work, Claude removed the user from the key, the office from the key, and the role check, one at a time. The tests failed each time, and the code was put back.

## Problems along the way

- **The first `cf auth login` failed** with "Authentication error". Running it again worked.
- **Chrome showed QUIC and connection-reset errors** when I opened the live server. I turned off QUIC in `chrome://flags` and reloaded the page.
- **ChatGPT got a 403, but only on localhost.** The local server adds a header that ChatGPT's site refuses. On the deployed server it worked.
- **I lost the bookkeeper's password.** There is no password reset. I made a new bookkeeper account, `bk@example.com`, invited it from the partner account, and wrote the password down this time.
- **The invite link said "not found".** My browser was still signed in as another account. The page now shows which account you are using and has a "Use another account" button.
- **ChatGPT saved the same note three times.** `create_note` is not idempotent: every call makes another note, and the server doesn't notice the repeat. This is still open. One fix would be to let the app send a unique key with each save, so a repeat returns the first note.
- **The sign-in page also worked over plain `http://`.** The security review found this. Pages now move to `https://`, and everything else over `http://` is refused.

## Open gaps

- **Partners can't remove staff or cancel an invite.** If a bookkeeper leaves, they keep their access. An unused invite stops working after 48 hours. This is the most important gap before real use.
- **Email addresses aren't verified,** and there is no password reset, because there is no email service. An invite needs both the secret link and an account with the matching address.
- **`create_note` can save duplicates,** as described above.

## How to run it

From inside `step-04-auth/`:

```powershell
npm install
npm run dev         # local server at http://localhost:5173/mcp
npm run typecheck
npm test
npm run deploy      # puts it on the public address
```

Before the first `npm run dev`, copy `.dev.vars.example` to `.dev.vars`, put in a new random secret, and create the local tables:

```powershell
npx cf d1 migrations apply bb2f499f-0162-43d4-a0ce-5ed23a09afb4 --dir migrations --local
```

Without `--local`, that command changes the live database.

**Watching change notifications:** the two `curl` commands are in [step 3's notes](../step-03-resources-and-prompts/NOTES.md#watching-the-notification-arrive-two-terminals-npm-run-dev). For this step, use port 5173, add an `Authorization: Bearer <token>` header, and send `client` instead of `account`. I haven't run them again for this step.

## Practice answers

## Defence video

## Reflection

What I learned: In Step 04 I learned auth: without a key (token) the guard gives 401, and with a bookkeeper's key I can't open the partner's things (403). The partner can see the staff list but not the bookkeepers' notes, and for Norwegian client data I must follow GDPR and keep it in the EU.

What was hard and how I got past it: The hard part was signing in as the bookkeeper, because I forgot the password. I understood that in one browser I must sign out first, and that Claude's connector must be disconnected first. I got past it by using Disconnect → Connect, making a new bookkeeper bk@example.com, and writing the password down.

What I will learn next: Next I will learn how a partner can remove a member who no longer works in the office, how to stop duplicate notes when ChatGPT retries, and then how to use an EU database for real client data.

1. B