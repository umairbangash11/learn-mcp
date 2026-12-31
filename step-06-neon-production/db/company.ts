import type { Client } from "pg";

/**
 * Says which company the rest of this transaction is about, as forTenant does in the
 * server. Row-level security is forced on the owner too, so the scripts need it as
 * well. Call it after BEGIN: `true` means that the setting ends with the transaction.
 */
export async function setCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}
