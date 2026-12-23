import { printAnomalies, showAnomalies } from "./anomalies.ts";
import { connectDirect } from "./connect.ts";

// Usage: npm run db:anomalies. Only ever the dev branch, and every change is rolled back.
try {
  const client = await connectDirect("dev");
  try {
    printAnomalies(await showAnomalies(client));
  } finally {
    await client.end();
  }
} catch (error) {
  // A database error can name the host and user, so print only its code.
  const { code, message } = error as { code?: string; message?: string };
  console.error(code ? `Database error ${code}.` : message);
  process.exitCode = 1;
}
