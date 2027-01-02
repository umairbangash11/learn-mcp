import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Query } from "../db/client";
import type { TenantContext } from "./context";
import { tenantKey } from "./names";
import { forTenant } from "./router";

export const CURRENCIES = ["NOK", "SEK", "DKK", "EUR", "USD", "GBP"] as const;

export const settingsSchema = z.object({
  currency: z.enum(CURRENCIES).describe("The company's main currency."),
  fiscal_year_start_month: z.number().int().min(1).max(12).describe("The month its fiscal year starts in, from 1 (January) to 12."),
  sales_threshold: z.number().min(0).nullable().describe("The sales threshold, in the company's currency. null when there is none."),
});
export type Settings = z.infer<typeof settingsSchema>;

/** What a company has until a partner changes something. The same as in migration 009. */
const DEFAULTS: Settings = { currency: "NOK", fiscal_year_start_month: 1, sales_threshold: null };

/**
 * How long a copy lives in KV. Clearing it after a change is what keeps it fresh. This is
 * the safety net: if clearing fails, or someone read the old row just before the change
 * and stored it just after, the old copy is gone within five minutes.
 */
const CACHE_SECONDS = 300;

// Postgres sends numeric as text, to keep every digit. Our amounts fit a JavaScript number.
const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold";

/** KV is only a quick copy, so a problem there is logged and never fails the call. */
async function tryCache<T>(what: string, { orgId, requestId }: TenantContext, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    console.error(`settings cache: ${what} failed`, { orgId, requestId }, error);
    return null;
  }
}

/** Reads the truth, from the company's own database. Use this when a wrong value would do harm. */
function readFromDatabase(ctx: TenantContext): Promise<Settings> {
  return forTenant(ctx, async (query) => {
    const [row] = await query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [ctx.orgId]);
    return row ?? DEFAULTS;
  });
}

/**
 * Reads the settings, from KV when it has a copy. KV spreads changes around the world
 * slowly, so this can be a few minutes old. That is fine for showing a setting.
 */
export async function readSettings(ctx: TenantContext): Promise<Settings> {
  // A company we can't place is refused here too, even if KV still has its settings.
  if (ctx.route.error) throw ctx.route.error;
  const key = tenantKey(ctx, "settings");
  // Checked like any input: an older version of this server may have stored another shape.
  const cached = settingsSchema.safeParse(await tryCache("reading", ctx, () => env.SETTINGS_CACHE.get(key, "json")));
  if (cached.success) return cached.data;

  const settings = await readFromDatabase(ctx);
  await tryCache("storing", ctx, () => env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }));
  return settings;
}

/** Saves the given settings and keeps the others. Check that the caller is a partner first. */
export async function updateSettings(ctx: TenantContext, changes: Partial<Settings>): Promise<Settings> {
  const saved = await forTenant(ctx, (query) => save(query, ctx.orgId, changes), { write: true });
  // Only after saving. The other way round, a colleague could ask in between, and the
  // old settings would be stored again.
  await tryCache("clearing", ctx, () => env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings")));
  return saved;
}

async function save(query: Query, orgId: string, changes: Partial<Settings>): Promise<Settings> {
  const [row] = await query<Settings>(
    `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold)
     VALUES ($1, COALESCE($2::text, $6), COALESCE($3::int, $7), $4::numeric)
     ON CONFLICT (org_id) DO UPDATE SET
       currency = COALESCE($2::text, s.currency),
       fiscal_year_start_month = COALESCE($3::int, s.fiscal_year_start_month),
       -- null is a real value here (no threshold), so $5 says whether it was given.
       sales_threshold = CASE WHEN $5::boolean THEN $4::numeric ELSE s.sales_threshold END,
       updated_at = now()
     RETURNING ${COLUMNS}`,
    [
      orgId, changes.currency ?? null, changes.fiscal_year_start_month ?? null, changes.sales_threshold ?? null,
      changes.sales_threshold !== undefined, DEFAULTS.currency, DEFAULTS.fiscal_year_start_month,
    ],
  );
  if (!row) throw new Error("The settings weren't saved.");
  return row;
}
