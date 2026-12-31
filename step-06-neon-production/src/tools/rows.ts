import { z } from "zod";
import type { Row } from "../sales/questions";

/** One row of an answer. Its columns depend on the question. */
export const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

export function rowAsText(row: Row): string {
  return Object.entries(row)
    .map(([column, value]) => `${column}: ${value ?? "none"}`)
    .join(", ");
}

/** For clients that show only the text. */
export function rowsAsText(rows: Row[]): string {
  return rows.map((row) => `- ${rowAsText(row)}`).join("\n");
}
