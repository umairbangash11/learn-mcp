Live server: https://learn-mcp-step-06.umairbangash.workers.dev/mcp

# Step 06 notes: Production data tools on Neon

Route: on my own, for the FDE Hackathon
Hours: in class 0 · at home 13 · total 13

## What I built and how to run it

My step 05 sales server, made ready for real clients. The demo data is still the made-up accounting office M & N Regnskap AS.

- **Hyperdrive**: the Worker reaches Neon through Cloudflare Hyperdrive (config `42921a0b617b40d5831442870e23a8c3`), which keeps a few connections open and shares them. Query caching is off.
- **Two Neon branches**: `step-06` is live (made from `step-05`, with its data), and `step-06-dev` is for local work (made from `step-06`).
- **Two database roles**: the owner (`neondb_owner`) runs migrations and seeding only. The Worker signs in as `stockroom_connector`, created in `005_connector_role.sql` with `NOBYPASSRLS`. It can read the sales tables and add orders, but it can't update, delete, truncate or change tables.
- **New tools**:
  - `list_orders`: orders newest first, 20 per page (50 at most), with filters for dates, client and service, and a cursor for the next page.
  - `get_sales_summary`: totals by month, service or client, plus the overall total.
  - `create_order`: saves an order and its lines in one transaction (all or nothing). Prices come from the database, never from the model. A `request_id` stops a retry from saving the same order twice.
- **Row-level security**: forced on all ten tables with an `org_id` (`007_row_level_security.sql`). Every tool runs through `forTenant`, which sets the company from the signed-in user's token for one transaction only.
- **Tests**: 238 automated tests pass, including the data matrix, the tool matrix and the query check.

How to run it:

- `npm install`, then `npm test`
- `npm run db:migrate -- step-06-dev` (or `step-06`) applies the numbered migrations, after checking the Neon branch ID
- `npm run db:role -- step-06-dev check` checks the connector role's rights
- `npm run db:seed -- step-06 <office ID>` copies the demo sales into an office
- Secrets stay in git-ignored files only: `.dev.vars`, `.env`, `db/.env.dev` and `db/.env.step-06`

What I tested on the live server:

| Test | Claude | ChatGPT |
|---|---|---|
| Page through orders | 5 per page, MN-1087 first, then 5 different orders | MN-1088 first, then 5 different orders |
| Sales summary | 1,305,395 NOK | 1,317,695 NOK (after MN-1088 was saved) |
| Create an order | MN-1088, Rimfrost Elektro AS, 12,300 NOK | MN-1089, Havskvett Fisk AS, 22,800 NOK |

- Before the demo data was copied in, my new office showed 0 rows in every table, so it couldn't see any other office's data.
- Both new orders are saved in Neon with the right lines and prices. The other offices still have 87 orders each.
- Hyperdrive's metrics showed 79 queries, 0 errors, 69 ms latency, 0 cache hits and 0 B cached, so the requests went through Hyperdrive and nothing came from a cache.

Screenshots: `claude.png` (paging), `claude-summary.png`, `claude-create-order.png`, `chatgpt.png` (paging), `chatgpt-summary.png` and `chatgpt-create-order.png`.

## My decisions

- **`request_id` on `create_order`**: in step 04, ChatGPT retried and saved the same note three times. Now a retry returns the first order: five copies sent at once saved one order.
- **Anyone in the office may create orders**: in an accounting office, bookkeepers enter invoices every day, not only partners.
- **Four questions removed from `answer_business_question`** (monthly revenue, top products, best customers, latest orders): `list_orders` and `get_sales_summary` now do these jobs, so the model has one clear tool for each question.
- **Prices from the database only**: if the model sends a price, the call is refused, so nobody can change a price or give a discount by accident.
- **Hyperdrive caching off**: the cache knows the query text but not the company, so it could give one office another office's rows.
- **The connector role is made in a migration, not in the Neon console**: a role made in the console gets `BYPASSRLS`, which skips every policy.
- **Neon branches**: `step-06` was made from `step-05`, not `production`, because `production` only holds the test data from my step 05 mistake.

## Problems and how I fixed them

- When I made the `step-06` branch, Neon chose `production` as its parent. I changed it to `step-05` before clicking Create.
- I named the address file `db/.env` instead of `db/.env.step-06`, so the scripts couldn't find it. Claude renamed it without opening it.
- I wrote `slmode` instead of `sslmode` in `db/.env.dev`, so Neon refused the connection. Lesson: copy the address from Neon and don't change it by hand.
- I reset the owner's password on `step-06-dev` by mistake, because the Neon Roles page showed only `neondb_owner`. I put the new address in `db/.env.dev`, and it did no harm. Then Claude made a command that sets the connector's password and saves it in the git-ignored file, so I never saw or pasted it.
- Chrome showed `ERR_CONNECTION_RESET` on the sign-in page. It worked again after a reload.
- In ChatGPT, I first picked my old step 05 app by mistake, so its sign-in page didn't know my step 06 account. Opening the step 06 app fixed it.

## Which check catches which bug

Two guards keep each company's rows apart: the `org_id` filter in every query, and row-level security in Postgres. Each one hides a mistake in the other, so each needs its own check.

- **Data matrix** (`test/node/row-level-security.test.ts`): acts as one company against all ten tables, with a role that may do everything except skip the policies.
- **Tool matrix** (`test/isolation.test.ts`): calls every sales tool as two companies, signed in as the connector role, as in production.
- **Query check** (`test/query-check.test.ts`): the same tool calls, signed in as a role that skips row-level security, so only the queries' own filters are left.

| Planted bug | Data matrix | Tool matrix | Query check |
|---|---|---|---|
| A policy with `WITH CHECK (true)` | **Caught**: a row could be added for, or moved to, another company | Not run | Not run |
| `list_orders` running its query outside `forTenant` | Can't: it doesn't run the tools | **Caught**: no company was set, so the tool found no orders at all | Missed: the query's own filter still worked |
| `list_orders` without its `org_id` filter | Can't: it doesn't run the tools | Missed: row-level security still hid the other company's rows | **Caught**: the other company's orders appeared |

The first bug is planted and removed by the data matrix's own tests each time they run. The other two were planted by hand on 31 December 2026, and then removed.

## Practice

Practice:

## Reflection

What I learned

Hyperdrive keeps database connections open and shares them, so it doesn't create a new connection for every request. I also learned to make separate Neon branches for step 06: step-06 for the live server and step-06-dev for testing, so my experiments never touch the live data. Guard 2 is my code: it asks only for the data the person needs, not other offices' data. Guard 1 is the database itself: it shows only that office's rows, even if Guard 2 forgets. I also learned that the server signs in as a safe connector role, and I tested it with Claude and ChatGPT.

What was hard, and how I got past it

The hard part was the Roles page in Neon. It showed only neondb_owner, not my connector role, so I reset the owner's password by mistake. I got past it by copying the owner's new address into db/.env.dev, so everything worked again. Then Claude made a command that sets the connector's password and saves it in a git-ignored file, so I never had to see or paste the password.

What I will learn next on my own

Next I will learn step 07, multi-tenant MCP servers and databases, where many client offices use the same server and the same database safely.