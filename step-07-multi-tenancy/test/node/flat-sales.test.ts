import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANOMALIES } from "../../db/anomalies.ts";
import { runDemo } from "../../db/demo.ts";
import { FIRST_NORMAL_FORM, SECOND_NORMAL_FORM, THIRD_NORMAL_FORM } from "../../db/normal-forms.ts";
import { createMigratedDatabase, type OwnDatabase } from "./database.ts";

let database: OwnDatabase;
let client: Client;
beforeAll(async () => {
  database = await createMigratedDatabase();
  client = database.client;
});
afterAll(() => database.drop());

async function one(sql: string): Promise<Record<string, unknown>> {
  return (await client.query(sql)).rows[0];
}

describe("001_flat_sales.sql", () => {
  it("has a full year of orders for one demo company", async () => {
    expect(
      await one(`SELECT count(*)::int AS lines, count(DISTINCT order_number)::int AS orders,
        count(DISTINCT date_trunc('month', order_date))::int AS months, count(DISTINCT org_id)::int AS companies,
        min(order_date)::text AS first, max(order_date)::text AS last FROM staging.flat_sales`),
    ).toEqual({ lines: 256, orders: 87, months: 12, companies: 1, first: "2025-12-03", last: expect.stringMatching(/^2026-11-/) });
  });

  it("uses only example.com addresses", async () => {
    expect(await one("SELECT count(*)::int AS n FROM staging.flat_sales WHERE customer_email NOT LIKE '%@example.com'")).toEqual({ n: 0 });
  });

  it("has five cells with several services, each with as many categories, quantities and prices", async () => {
    const { rows } = await client.query(`SELECT cardinality(string_to_array(product_name, '; ')) AS names,
        cardinality(string_to_array(product_category, '; ')) AS categories,
        cardinality(string_to_array(quantity, '; ')) AS quantities,
        cardinality(string_to_array(unit_price, '; ')) AS prices
      FROM staging.flat_sales WHERE product_name LIKE '%; %'`);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(new Set(Object.values(row)).size).toBe(1);
  });
});

describe("the three anomalies", () => {
  it("happen as described, and leave the table unchanged", async () => {
    const fingerprint = () => one("SELECT md5(string_agg(f::text, '|' ORDER BY sheet_row)) AS all_rows FROM staging.flat_sales f");
    const before = await fingerprint();
    const [update, insert, remove] = Object.values(await runDemo(client, ANOMALIES));

    expect(update?.[0]?.rows.map((r) => r.customer_city)).toEqual(["Drammen", "Oslo"]);
    expect(update?.[2]?.rows.map((r) => r.customer_city)).toEqual(["Harstad", "Tromsø"]);
    expect(insert?.[0]?.result).toMatch(/^Refused: null value in column "order_number"/);
    expect(remove?.[0]?.rows).toHaveLength(1);
    expect(remove?.[2]?.rows).toEqual([{ client_rows_left: 0, service_rows_left: 0 }]);
    expect(await fingerprint()).toEqual(before);
  });
});

describe("002_first_normal_form.sql", () => {
  it("keeps every line and every krone", async () => {
    // Worked out here in TypeScript, not SQL, so a mistake in the migration can't hide.
    const { rows } = await client.query("SELECT order_number, product_name, quantity, unit_price FROM staging.flat_sales");
    const expected = rows
      .flatMap((r) => {
        const [quantities, prices] = [r.quantity.split("; "), r.unit_price.split("; ")];
        return r.product_name
          .split("; ")
          .map((name: string, i: number) => [r.order_number, name, Number(quantities[i]), Number(prices[i])].join("|"));
      })
      .sort();
    const after = await client.query("SELECT order_number, product_name, quantity, unit_price FROM staging.sales_1nf");
    const actual = after.rows.map((r) => [r.order_number, r.product_name, r.quantity, Number(r.unit_price)].join("|")).sort();
    expect(actual).toEqual(expected);
    // 256 rows, where 5 of them held 15 services between them.
    expect(actual).toHaveLength(256 - 5 + 15);
  });

  it("leaves no lists behind", async () => {
    expect(
      await one("SELECT count(*)::int AS n FROM staging.sales_1nf WHERE product_name LIKE '%;%' OR product_category LIKE '%;%'"),
    ).toEqual({ n: 0 });
  });

  it("shows the difference before and after", async () => {
    const [before, after] = Object.values(await runDemo(client, FIRST_NORMAL_FORM));
    expect(before?.[0]?.rows).toHaveLength(5);
    expect(before?.[1]?.result).toMatch(/^Refused: invalid input syntax for type integer/);
    expect(after?.[0]?.rows).toHaveLength(3);
    expect(after?.[1]?.rows[0]).toMatchObject({ lines: 266, orders: 87, vat_returns: before?.[2]?.rows[0]?.really });
    expect(after?.[2]?.rows).toHaveLength(2);
  });
});

describe("003_second_normal_form.sql", () => {
  it("gives back exactly the 1NF rows when the three tables are joined", async () => {
    const joined = `SELECT i.org_id, i.order_number, o.order_date, o.customer_name, o.customer_email, o.customer_city,
        i.product_name, p.product_category, i.quantity, i.unit_price
      FROM staging.order_items_2nf i
      JOIN staging.orders_2nf o USING (org_id, order_number)
      JOIN staging.products_2nf p USING (org_id, product_name)`;
    // EXCEPT in both directions: nothing missing and nothing extra.
    expect((await client.query(`${joined} EXCEPT SELECT * FROM staging.sales_1nf`)).rows).toEqual([]);
    expect((await client.query(`SELECT * FROM staging.sales_1nf EXCEPT ${joined}`)).rows).toEqual([]);
  });

  it("refuses a line that points at another company's order", async () => {
    await client.query("BEGIN");
    try {
      await client.query("INSERT INTO staging.products_2nf VALUES ('other-office', 'VAT return', 'Tax')");
      await expect(
        client.query("INSERT INTO staging.order_items_2nf VALUES ('other-office', 'MN-1001', 'VAT return', 1, 1)"),
      ).rejects.toMatchObject({ code: "23503" }); // foreign key violation
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("fixes the insert anomaly, but not yet the client's", async () => {
    const [before, after, notYet] = Object.values(await runDemo(client, SECOND_NORMAL_FORM));
    expect(before?.[0]?.rows).toHaveLength(6);
    expect(after?.[0]?.rows).toEqual([{ orders: 87, products: 8, order_lines: 266, total_nok: "1305395.00" }]);
    expect(after?.[1]?.result).toBe("INSERT: 1 row(s)");
    expect(after?.[2]?.result).toMatch(/^Refused: .*violates foreign key constraint/);
    expect(notYet?.[0]?.rows).toEqual([
      { customer_city: "Drammen", orders: 4 },
      { customer_city: "Oslo", orders: 3 },
    ]);
    expect(notYet?.[3]?.rows).toEqual([{ service_rows_left: 1, client_rows_left: 0 }]);
  });
});

describe("004_third_normal_form.sql", () => {
  it("gives back every line when joined, apart from the cities it settled", async () => {
    const joined = `SELECT i.org_id, o.order_number, o.order_date, c.name, c.email, p.name, g.name, i.quantity, i.unit_price
      FROM order_items i
      JOIN orders o USING (org_id, order_id)
      JOIN customers c USING (org_id, customer_id)
      JOIN products p USING (org_id, product_id)
      JOIN categories g USING (org_id, category_id)`;
    const before = `SELECT org_id, order_number, order_date, customer_name, customer_email, product_name, product_category,
      quantity, unit_price FROM staging.sales_1nf`;
    expect((await client.query(`${joined} EXCEPT ${before}`)).rows).toEqual([]);
    expect((await client.query(`${before} EXCEPT ${joined}`)).rows).toEqual([]);
  });

  it("changed the city on Elgtråkk Sport's old orders, and on no other client's", async () => {
    const { rows } = await client.query(`SELECT DISTINCT c.email, c.city, s.customer_city AS was
      FROM customers c JOIN staging.orders_2nf s ON s.org_id = c.org_id AND s.customer_email = c.email
      WHERE s.customer_city <> c.city`);
    expect(rows).toEqual([{ email: "elgtrakk@example.com", city: "Oslo", was: "Drammen" }]);
  });

  it("fixes all three anomalies and keeps the price of old sales", async () => {
    const [before, after, anomalies, copy] = Object.values(await runDemo(client, THIRD_NORMAL_FORM));
    expect(before?.[0]?.rows).toHaveLength(7);
    expect(after?.[0]?.rows).toMatchObject([{ city: "Oslo" }]);
    expect(after?.[1]?.rows).toEqual([
      { customers: 20, categories: 5, products: 8, orders: 87, order_lines: 266, total_nok: "1305395.00" },
    ]);
    expect(anomalies?.[0]?.result).toBe("UPDATE: 1 row(s)");
    expect(anomalies?.[1]?.result).toBe("INSERT: 1 row(s)");
    expect(anomalies?.[4]?.rows).toEqual([{ client_city: "Tønsberg", service_price: "4500.00" }]);
    expect(anomalies?.[5]?.result).toMatch(/^Refused: .*violates foreign key constraint/);
    expect(copy?.[0]?.rows).toMatchObject([{ todays_price: "990.00", lowest_sold_at: "950.00" }]);
    expect(copy?.[2]?.rows).toEqual([{ ...copy?.[0]?.rows[0], todays_price: "1050.00" }]);
  });

  // Postgres's codes: 23502 empty, 23503 foreign key, 23505 duplicate, 23514 CHECK.
  const refused: [string, string, string][] = [
    ["a quantity of -3", "23514", "UPDATE order_items SET quantity = -3"],
    ["a negative price", "23514", "UPDATE products SET price = -1"],
    ["a client without a city", "23502", "UPDATE customers SET city = NULL"],
    ["the same email twice", "23505", "INSERT INTO customers (org_id, name, email, city) VALUES ('demo-mn-regnskap', 'Copy', 'elgtrakk@example.com', 'Oslo')"],
    ["the same order number twice", "23505", "INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT org_id, 'MN-1001', customer_id, '2026-12-01' FROM customers LIMIT 1"],
    ["an order for another company's client", "23503", "INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT 'other-office', 'X-1', customer_id, '2026-12-01' FROM customers LIMIT 1"],
    ["a line for another company's product", "23503", `WITH c AS (INSERT INTO customers (org_id, name, email, city) VALUES ('other-office', 'A', 'a@example.com', 'Oslo') RETURNING customer_id),
      o AS (INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT 'other-office', 'X-1', customer_id, '2026-12-01' FROM c RETURNING order_id)
      INSERT INTO order_items SELECT 'other-office', o.order_id, p.product_id, 1, 1 FROM o, (SELECT product_id FROM products LIMIT 1) p`],
  ];
  it.each(refused)("refuses %s", async (_what, code, sql) => {
    await client.query("BEGIN");
    try {
      await expect(client.query(sql)).rejects.toMatchObject({ code });
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("allows the same email and order number in another company", async () => {
    await client.query("BEGIN");
    try {
      await client.query(`WITH c AS (INSERT INTO customers (org_id, name, email, city)
          VALUES ('other-office', 'Elgtråkk Sport AS', 'elgtrakk@example.com', 'Oslo') RETURNING customer_id)
        INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT 'other-office', 'MN-1001', customer_id, '2026-12-01' FROM c`);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
