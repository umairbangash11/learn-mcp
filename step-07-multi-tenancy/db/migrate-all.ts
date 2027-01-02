export interface Outcome {
  name: string;
  applied?: string[];
  error?: unknown;
}

/**
 * Updates every tenant database, one after the other. One that fails doesn't stop the
 * rest, but it is reported: a database left behind has tools that fail for one
 * customer only, which is hard to notice.
 */
export async function migrateAll(names: readonly string[], migrateOne: (name: string) => Promise<string[]>): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const name of names) {
    try {
      outcomes.push({ name, applied: await migrateOne(name) });
    } catch (error) {
      outcomes.push({ name, error });
    }
  }
  return outcomes;
}
