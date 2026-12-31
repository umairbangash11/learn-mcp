Live server: (not deployed yet: add the `/mcp` URL after instruction 7)

# Step 06 notes: Production data tools on Neon

Route:
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

## My decisions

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

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
