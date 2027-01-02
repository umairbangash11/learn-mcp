import type { TenantContext } from "./context";

/**
 * Goes with every queue message, Workflow run, task and event (step 11 onward), so
 * background work knows whose it is.
 *
 * It has no role and no route on purpose. The work may run hours later, when the user
 * has been demoted or removed, so the handler must look both up again before it acts.
 */
export type TenantEnvelope = Readonly<Pick<TenantContext, "orgId" | "userId" | "requestId">>;

export function envelopeOf({ orgId, userId, requestId }: TenantContext): TenantEnvelope {
  return { orgId, userId, requestId };
}
