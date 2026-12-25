Live server: https://learn-mcp-step-05.umairbangash.workers.dev/mcp

# Step 05 notes: Relational databases and normal forms with Neon

## What I built

In step 05 the server moved from KV notes storage to a real database, Neon Postgres. Sign-in stays in D1.

1. Copied step 04 into step 05, with its own Worker (`learn-mcp-step-05`), its own D1 sign-in database (`learn-mcp-step-05-auth`) and no shared resources.
2. Made a Neon project (`step-05-relational-db`, AWS Frankfurt, Postgres 18) with two branches: `dev` for rough work and `step-05` for the live, graded data.
3. Connected the server to Neon with the `pg` driver. The connection string is a secret: in `.dev.vars` for local runs, and a Worker secret for the live server.
4. Loaded a messy spreadsheet (`staging.flat_sales`, 256 rows) and showed its three problems.
5. Cleaned it into neat tables with three migrations: 1NF, 2NF and 3NF.
6. Removed the notes tools and added three read-only tools that Claude and ChatGPT can use to explain the tables and answer questions.
7. Deployed it live on Cloudflare.
8. Tested it in Claude and ChatGPT, with screenshots.

The demo data is a made-up accounting office, M & N Regnskap AS, that sells bookkeeping, VAT returns, payroll and other services to 20 made-up clients. All names and emails are invented (example.com).

## In my own words

- 1NF: one thing in one box. Not egg and milk in one box.
- 2NF: the date is written once on the receipt, not on every row.
- 3NF: the client's name and city are written once in the client list, and each receipt just says "client 7".

## The messy spreadsheet and its three problems

`001_flat_sales.sql` creates `staging.flat_sales`: one row per order line for a year (December 2025 to November 2026), with the client's name, email and city and the service's name, category and price repeated on every row. Five rows put several services in one cell, such as `5; 4; 1`.

| Problem | What I saw |
|---|---|
| Update anomaly | Elgtråkk Sport AS is in Drammen on 15 rows and Oslo on 11. Changing the city on one order of Rimfrost Elektro gave it two cities too. |
| Insert anomaly | A new service nobody has bought ("Sustainability report") can't be added: `null value in column "order_number"`. |
| Delete anomaly | Deleting order MN-1066 also lost the client Måneskinn Yoga and the only price of "Company registration" (4,500 NOK). |

All three have the same cause: one row holds facts about a client, a service and an order at once.

## From messy to neat: 1NF, 2NF, 3NF

### 1NF: one value per cell (`002_first_normal_form.sql`)

- Rule: each cell holds one value, with no lists.
- Broken columns: `product_name`, `product_category`, `quantity` and `unit_price` held lists on five rows.
- Fix: `staging.sales_1nf` gives each service its own row. 256 rows became 266.
- Result: totals now add up (1,305,395 NOK). Before, `"5; 4; 1"` isn't a number, so 43,480 NOK was hidden.
- Still broken: Elgtråkk Sport still has two cities.

### 2NF: every column depends on the whole key (`003_second_normal_form.sql`)

- Rule: the key of a line is company + order + service, and every other column must depend on all of it.
- Broken columns: order date and client details depend only on the order. Category depends only on the service.
- Fix: three tables.

| Fact | Depends on | New table |
|---|---|---|
| Order date, client name, email, city | the order | `staging.orders_2nf` |
| Category | the service | `staging.products_2nf` |
| Quantity, unit price | order and service | `staging.order_items_2nf` |

- Result: 87 orders, 8 services and 266 lines, still 1,305,395 NOK. A service can exist before anyone buys it, and deleting an order no longer loses a service.
- Still broken: the client's city still lives on the order, so Elgtråkk still has two cities, and deleting a client's only order still loses the client.

### 3NF: no column depends on another non-key column (`004_third_normal_form.sql`)

- Rule: a column must describe the key of its own table, not another column.
- Broken column: `customer_city` depends on the client, not on the order.
- Fix: the final five tables: `customers`, `categories`, `products`, `orders` and `order_items`. An order only says which client it belongs to.
- Result: 20 clients, 5 categories, 8 services, 87 orders, 266 lines, still 1,305,395 NOK. All three problems are gone, and deleting a client who has orders is refused.
- Where a client had two cities, the most recent order wins, so Elgtråkk Sport is now in Oslo. The old cities stay only in the staging tables.

### The copy we keep on purpose

`order_items.unit_price` keeps the price on the day of the sale, and `products.price` is today's price. This breaks 3NF on purpose: when today's bookkeeping price went from 990 to 1,050 NOK in a test, past bookkeeping sales stayed at 731,870 NOK. Old invoices must never change.

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has"
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : "groups"

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "unique per company"
        numeric price "today's price, >= 0"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_number "unique per company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        bigint order_id PK
        bigint product_id PK
        integer quantity "> 0"
        numeric unit_price "price at sale, copy on purpose"
    }
```

Every key starts with `org_id` (the company from step 04), including the foreign keys, so no row can point at another company's row.

## The three tools

| Tool | What it does | Example question |
|---|---|---|
| `describe_schema` | The map of the database: tables, columns, keys and links, and how many rows my company has | "How is our sales data organised?" |
| `answer_business_question` | A menu of ten named questions, each a fixed query | "Who are our five best clients?" |
| `compare_designs` | Asks the old spreadsheet and the new tables the same question and shows where they disagree | "Why did the old spreadsheet give a client two cities?" |

The ten questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `average_order_value`, `customers_by_city`, `new_customers_by_month`, `inactive_customers`, `price_changes` and `latest_orders`.

How they stay safe:

- The model never writes SQL. It only picks a name from the menu, and dates and limits are passed as parameters.
- The company comes from the verified sign-in. No tool has an input for it.
- Read-only twice: `readOnlyHint` is set, and the queries run in a read-only transaction, so Postgres refuses writes.

## Decisions

- Neon for business data, D1 for sign-in only.
- The `pg` (node-postgres) driver, which Neon recommends with Hyperdrive in step 6. One new connection per request, with an error listener.
- A small migration runner of our own (`npm run db:migrate -- <branch>`): numbered SQL files, applied once and in order, recorded in `schema_migrations` with a checksum. An edited old file is refused.
- Two Neon branches: `dev` to try each migration first, then `step-05` for the live server. Both got the same four migrations (same checksums).
- The migration and seed commands check the Neon branch ID first and stop if it isn't `dev` (`br-icy-dream-bgkkoytg`) or `step-05` (`br-solitary-forest-bg588l0d`).
- Tests run on a real Postgres 18.7, the same version as Neon, started fresh for each test run (`embedded-postgres`), not a mock.
- Neon region: Frankfurt (EU), because real Norwegian client data must follow GDPR. This step uses only made-up data.
- `npm run db:seed -- step-05 <office ID>` copies the demo sales into my own office, so my signed-in account can see them.

## Tests

- 123 automated tests pass, including isolation between two offices and 20 overlapping calls.
- Before seeding, "Who are our five best clients?" answered that my company has no sales data yet. This proved the live server reaches Neon and my office can't see the demo company's data.

| Question | Claude | ChatGPT |
|---|---|---|
| How is our sales data organised, and how do the tables relate? | 5 linked tables + the old sheet | Same |
| Who are our five best clients? | Havskvett Fisk AS first, 179,920 NOK | Same |
| Why did the old spreadsheet give a client two cities? | Elgtråkk Sport: Drammen and Oslo | Same |
| Delete order MN-1066. | Refused: the tools only read | Same |

## Problems and how I fixed them

- My data went to the wrong branch. I copied the connection string while the Connect box was on `production`, so migrations 001 and 002 ran there instead of `dev`. I found it myself by running `SELECT count(*) FROM staging.flat_sales;` on each branch: `dev` gave an error and `production` gave 256. Fix: I put the `dev` string in `.dev.vars`, and the migration commands now check the branch ID before changing anything. Lesson: always check which branch the Connect box shows before copying.
- A screenshot showed my Neon password. I reset the `neondb_owner` password in Neon and copied a new connection string. Lesson: never take a screenshot of `.dev.vars`.
- I wrote `Database_Url` instead of `DATABASE_URL`, so the server couldn't find it. Names must match exactly.
- The next morning `.dev.vars` held the wrong branch's string again. I found it by comparing the `ep-…` hostname in Neon's Connect box with the one in the file.
- On Windows, the test database left Postgres processes running after each test run. Claude switched to a clean shutdown.
- Every successful database call logged a false "connection lost". This is fixed: only real losses are logged now.
- The isolation tests missed a planted leak when only a count changed. The tests are stricter now: with a leak planted in every sales query, all 14 sales checks fail, as they should.
- I forgot the password of my first sign-up, so I made a new account and wrote the password down.
- ChatGPT's Connect button kept loading. Reloading the page and clicking Connect once more opened the sign-in page.
- Node 26.7 was older than the 26.12 that `cf` asks for, so I updated to 26.15.1 before deploying.

## Screenshots

## Screenshots

- `claude.png`: Claude explains the five linked tables and how they relate.
- `claude-best-client.png`: Claude names the five best clients.
- `claude-old-sheet.png`: Claude explains why Elgtråkk Sport had two cities.
- `claude-delete.png`: Claude refuses to delete order MN-1066.
- `chatgpt.png`: ChatGPT explains the tables and their row counts.
- `chatgpt-best-clients.png`: ChatGPT names the five best clients.
- `chatgpt-old-sheet.png`: ChatGPT explains why Elgtråkk Sport had two cities.
- `chatgpt-delete.png`: ChatGPT refuses to delete order MN-1066.

## Practice answers

Practice:

## Reflection

What I learned: I learned to use two database branches: dev, the rough one, where I check and test, and step-05, which holds the neat data for the live server. I learned 1NF: one product in one box, never two in one box. 2NF: the date is written once, not repeated on every row. 3NF: three receipts all point to one client ID, like 7, so the client's details are written once. I also learned the 3 tools: describe_schema shows how the data is organised, answer_business_question answers questions like "who is our best client?", and compare_designs compares the old sheet with the new tables.

What was hard and how I got past it: The hard part was that my data went to the wrong branch, production, instead of dev, because I copied the wrong connection string. I checked each branch in Neon with a count query and found the data in production. I corrected it by putting the dev connection string in .dev.vars, and Claude added a branch ID check, so the data can't go to the wrong branch again.

What I will learn next: Next I will learn how Claude can create a new order safely, saving the order and its lines together in one transaction, and how row-level security makes the database itself keep each office's data apart, even if my code has a bug.
