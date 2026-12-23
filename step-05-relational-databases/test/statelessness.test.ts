import { beforeAll, describe, expect, it } from "vitest";
import { callToolOk } from "./mcp";
import { connectAs } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

let first: string;
let second: string;

beforeAll(async () => {
  first = await connectAs("First Partner", "first@example.com");
  second = await connectAs("Second Partner", "second@example.com");
  await loadTinyCompany(officeOf(first));
  await loadTinyCompany(officeOf(second));
  // The same company, except that everything costs ten times as much.
  await asOwner((client) => client.query("UPDATE order_items SET unit_price = unit_price * 10 WHERE org_id = $1", [officeOf(second)]));
});

describe("a stateless server", () => {
  it("keeps 20 overlapping calls from two offices apart", async () => {
    const tokens = Array.from({ length: 20 }, (_, i) => (i % 2 ? second : first));
    const results = await Promise.all(
      tokens.map((token) => callToolOk("answer_business_question", { question: "average_order_value" }, token)),
    );
    expect(results.map((r) => (r.structuredContent?.rows as { average: number }[])[0]?.average)).toEqual(
      tokens.map((token) => (token === first ? 530 : 5300)),
    );
  });
});
