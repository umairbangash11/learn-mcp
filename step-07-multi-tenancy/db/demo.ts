import type { Client } from "pg";
import { setCompany } from "./company.ts";
import { DEMO_COMPANY } from "./seed.ts";

/*
 * Runs a list of explained SQL statements and shows what each one returns. It
 * all happens in one transaction that is always rolled back, so a demonstration
 * never changes the database.
 */

interface Step {
  say: string;
  sql: string;
  /** This statement is supposed to be refused. */
  fails?: boolean;
}

/** Statements grouped under a title. */
export type Demo = Record<string, Step[]>;

export interface Outcome {
  say: string;
  sql: string;
  rows: Record<string, unknown>[];
  /** What happened, for a statement that returns no rows. */
  result: string;
}

export async function runDemo(client: Client, demo: Demo): Promise<Record<string, Outcome[]>> {
  const shown: Record<string, Outcome[]> = {};
  await client.query("BEGIN");
  try {
    await setCompany(client, DEMO_COMPANY);
    for (const [title, steps] of Object.entries(demo)) {
      const outcomes: Outcome[] = [];
      for (const { say, sql, fails } of steps) {
        // A refused statement would end the transaction, so mark a point to return to.
        if (fails) await client.query("SAVEPOINT before_failure");
        try {
          const { rows, command, rowCount } = await client.query(sql);
          if (fails) throw new Error("This statement should have been refused.");
          outcomes.push({ say, sql, rows, result: `${command}: ${rowCount} row(s)` });
        } catch (error) {
          if (!fails || !(error as { code?: string }).code) throw error;
          await client.query("ROLLBACK TO SAVEPOINT before_failure");
          outcomes.push({ say, sql, rows: [], result: `Refused: ${(error as Error).message}` });
        }
      }
      shown[title] = outcomes;
    }
    return shown;
  } finally {
    await client.query("ROLLBACK");
  }
}

export function printDemo(shown: Record<string, Outcome[]>): void {
  for (const [title, outcomes] of Object.entries(shown)) {
    console.log(`\n=== ${title}`);
    for (const { say, sql, rows, result } of outcomes) {
      console.log(`\n${say}\n\n${sql};\n`);
      if (rows.length) console.table(rows);
      else console.log(`-> ${result}`);
    }
  }
}
