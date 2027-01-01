import { ANOMALIES } from "./anomalies.ts";
import { connectDirect } from "./connect.ts";
import { printDemo, runDemo } from "./demo.ts";
import { FIRST_NORMAL_FORM, SECOND_NORMAL_FORM, THIRD_NORMAL_FORM } from "./normal-forms.ts";

// Usage: npm run db:show -- anomalies   (or 1nf, 2nf, 3nf). Only ever the dev branch, and nothing is changed.
const DEMOS = new Map([
  ["anomalies", ANOMALIES],
  ["1nf", FIRST_NORMAL_FORM],
  ["2nf", SECOND_NORMAL_FORM],
  ["3nf", THIRD_NORMAL_FORM],
]);

try {
  const demo = DEMOS.get(process.argv[2] ?? "");
  if (!demo) throw new Error(`Say what to show: npm run db:show -- ${[...DEMOS.keys()].join(" | ")}`);
  const client = await connectDirect("dev");
  try {
    printDemo(await runDemo(client, demo));
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can name the host and user, so print only its code.
  const { code, message } = error as { code?: string; message?: string };
  console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
