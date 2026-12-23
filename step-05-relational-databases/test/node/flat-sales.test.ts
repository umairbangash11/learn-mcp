import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANOMALIES } from "../../db/anomalies.ts";
import { runDemo } from "../../db/demo.ts";
import { FIRST_NORMAL_FORM } from "../../db/normal-forms.ts";

let client: Client;
beforeAll(async () => {
  client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
});
afterAll(() => client.end());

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
