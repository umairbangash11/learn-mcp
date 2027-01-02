# Tenancy decision record

- **Date:** 1 January 2027
- **Status:** decided. Instruction 3 (the tenant context, names, envelope and logs) was built and tested on 2 January 2027. Instruction 4 (the tier list, the router and the scripts) was built and tested on 2 January 2027 with two test databases. The retailer's own Neon project and Hyperdrive config exist since the same day, but no office uses them until after the first deploy (instruction 8).
- **Question:** Stockroom serves many small distributors and one large retailer from one server. How do we keep each company's data apart?

A *tenant* is one customer company. In the code and on the pages it is called an office.

## The decision

| Customer | Tier | Where the data lives |
| --- | --- | --- |
| Small distributors | `shared` | Shared tables with row-level security, in one Neon database |
| The large retailer | `enterprise` | Its own Neon database, in its own Neon project, behind its own Hyperdrive config |

**Why shared tables for small distributors:** it is cheaper, and one building is much easier to update than 50 separate ones, because every change runs once.

**Why a dedicated database for the retailer:** it has a huge amount of data and could slow down the shared database for everyone (a noisy neighbour). It also asked for its own database, and it gets stronger separation.

**What we accept:** it costs more. Every change must run on two databases, the retailer needs its own Hyperdrive config, and it takes more money and work to run.

### When a company may move to its own database

Every company starts in the shared tables. It moves only for a reason we can write down:

- its contract asks for a separate database, or for data in a certain region
- its heavy work slows other companies, and limits alone can't solve that
- it needs its own backup or restore schedule

## The three options compared

| | Shared tables with row-level security | A schema per company | A database or Neon project per company |
| --- | --- | --- | --- |
| **Isolation** | Good, if every table has a forced policy and the company is set in every transaction. Postgres hides other companies' rows even when a query forgets its filter | The tables are separate, but the connection's schema setting decides whose tables are read. A wrong setting reads another company's tables | Strongest. A query can't reach another company's rows, unless our code picks the wrong database |
| **Cost** | Lowest: one database for everyone | Still one database, but more work to run | Highest: one more database, Hyperdrive config and set of passwords per company. Neon says idle projects cost almost nothing, because they pause |
| **Migrations** | Run once | Run once per company, in one database | Run once per company, in many databases. One that is missed falls behind and its tools fail |
| **Noisy neighbours** | Companies share the computing power, so one can slow the others | The same problem | Solved with a Neon project per company, because each project has its own computing power |
| **Backups** | Restoring the database takes every company back. To restore one, restore to a separate branch and copy that company's rows | Hard to restore one company alone | One company can be restored without touching the others |
| **Compliance** | Hardest to explain to a strict customer: one region, and its rows sit beside other companies' rows | The same region and database for all | Easiest: each project has its own region, and can be exported or deleted by itself |
| **Good for** | Many small customers | Teams that already know how to run it | Customers who pay for it or must have it |

### Why not a schema per company

It has the repeated migrations of separate databases and the noisy neighbours of a shared one. Neon generally advises against it for products like ours.

### Where we differ from Neon

Neon recommends a project for every customer, and calls shared tables a good starting point. We use shared tables for small distributors because one migration and one connection serve them all. We follow Neon's advice for the retailer.

### Why the retailer needs its own Neon project

A second database on the same Neon branch would separate the data, but would probably share the same computing power, so the retailer's reports could still slow everyone. Neon's guide doesn't say this directly: it is our reading of it. A separate project avoids the question, and doesn't use up this project's limit of 10 branches on the Free plan.

## What a dedicated database does not separate

The retailer should hear this from us before it signs:

- **The same Worker serves everyone.** The retailer gets each new version when everyone else does. If it ever needs to approve versions first, it needs its own deployment.
- **Sign-in data is shared.** Users, offices, members and tokens of all companies are in one D1 database, without row-level security. Only our code's filters keep them apart there.
- **The router is one piece of code.** If it picks the wrong database, separation fails. So it lives in one place, refuses when it isn't sure, and never falls back to the shared database.

### How the router decides

- The `tenants` table in the shared database is the tier list: one row per company, with its tier and the name of its Hyperdrive binding.
- A new office gets its row when it is created, always on the shared tier. The server's database role can't choose or change a tier. We do that with `npm run db:tier`, which refuses a company that already has sales in the shared tables, because it doesn't move them.
- **If the retailer's database is down, its calls fail with "try again in a moment".** The shared tables would show it no orders, which is wrong and alarming. They would also save its new orders where nobody looks for them, and break the promise in its contract.
- **If a company has no row, it is refused.** Guessing "shared" would do the same harm.
- **What we accept:** the tier list is in the shared database, so while that one is down, the retailer's sales tools stop too. Each request also needs one more short database call to read the list.

Row-level security stays on in the dedicated database too. Then the same code and the same tests work for both tiers.

## Rules for every request

1. The company comes only from the verified token. The user picks it when connecting, and it stays the same for that token's whole life.
2. Membership and role are read from the database on every request, so a removal or demotion counts on the next call.
3. No tool, resource or prompt accepts a company ID or user ID.
4. To work in another company, the user connects again. No tool switches company.
5. Tools never know which tier they run on.

## Where the server touches company data, and the plan

*Today* describes the code copied from step 06. The number is the instruction of this step that makes the change.

### Tools

| Place | Today | Plan |
| --- | --- | --- |
| `list_orders`, `get_sales_summary`, `answer_business_question`, `compare_designs`, `describe_schema` | Get a `caller` (user, company, role) and read through `forTenant`, in a read-only transaction. Every query also filters by `org_id` | Get the full tenant context instead of `caller` (3), and reach the database through the router (4) |
| `create_order` | The same, in a transaction that may write. Anyone in the office may use it | The same change (3, 4) |
| `list_company_members` | Reads D1, filtered by the caller's company. Partners only | Gets the tenant context (3) |
| `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` | Don't exist | Built on the tenant context from the start (5) |

### Resources and prompts

There are none today. Any that are added get the same tenant context as the tools, and the tests must cover them (3, 7).

### Keys, caches and cursors

| Place | Today | Plan |
| --- | --- | --- |
| Workers KV | Not used | Company settings only, under `org:<orgId>:settings`, always named with `tenantKey()` (3, 5). A change can take up to about a minute to show everywhere |
| Hyperdrive's query cache | Off, because it can't see which company a query ran for | Stays off, for the retailer's config too (4) |
| The `list_orders` cursor | Holds a position and the filters, not the company. A borrowed cursor only moves around in the caller's own orders, because the company comes from the token | Also bind it to the company and user, and refuse a borrowed one (7) |
| The Worker's memory | Holds no company data. Each request gets a new server | No change |

### Logs

| Place | Today | Plan |
| --- | --- | --- |
| Failed storage calls | Logged with company and user ID | Add the tier and request ID (3) |
| "Connection lost" in `forTenant` | Logged without the company | Add the company and request ID (3) |
| Successful database calls | Not logged | Log the company, tier, database and request ID, so that instruction 8 can show which database was reached (4). Never log tokens, inputs or rows |

### Sign-in and pages

| Place | Today | Plan |
| --- | --- | --- |
| `findCaller` | Already takes the company from the token, and reads membership and role from D1 on every request | Becomes the start of the tenant module, and also finds the tier (3, 4) |
| New and refreshed tokens | Membership is checked each time one is made | No change |
| `/select-office`, `/consent`, `/office`, `/invite` | Use the signed-in browser session, and Better Auth checks membership and role | Test a user who belongs to two companies, on the live server too (7, 8) |

### Scripts and background work

| Place | Today | Plan |
| --- | --- | --- |
| `db:migrate` | One branch at a time | One command for every tenant database, which reports any that failed (4) |
| `db:seed` | Takes an office ID, and is run only by us as the database owner | Must reach the right database for the office's tier (4) |
| Queues, Workflows, tasks, events | Don't exist | The `TenantEnvelope` type is made now, ready for step 11 onward (3) |

## Known gaps

1. **Fixed in instruction 3: the consent page was out of date.** It said an app could read sales "but not change them", although `create_order` can add orders since step 06. Step 06's own page still says so.
2. **Emails aren't verified.** The server sends no email, so an invitation link works for any account that was created with the invited address. Instruction 5 asks for a verified email before an invitation is accepted, and we must decide then how an email gets verified.
3. **No limits per company.** One busy company can still slow the other small ones. Per-user limits come in step 11.
4. **Short restore window.** Neon's Free plan can restore only the last 6 hours. A real customer needs a paid plan or separate backups.
5. **No way to close a company yet.** Its data would have to be deleted from Neon, KV and D1, after its sign-ins are stopped.

## Cross-tenant test results

Not run yet. Instruction 7 adds the tests in `test/tenancy/` and records the results here.

## Sources

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy) and [Neon plans](https://neon.com/docs/introduction/plans), read on 1 January 2027
- The AI Agent Factory, lessons [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/) and [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/)
