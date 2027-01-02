export type Branch = "dev" | "step-07" | "enterprise";

/**
 * This step's Neon branches: `step-07` is the live one, and `dev` (named step-07-dev
 * in Neon, because step 5 has a branch called dev) is for trying
 * things out. An ID isn't a secret. It proves that an address leads to the right
 * branch, so every other branch, production included, is refused.
 *
 * `enterprise` is the main branch of the large retailer's own Neon project.
 *
 * null means the branch isn't confirmed yet, so every connection to it is refused.
 * Never put an earlier step's IDs here: those branches are still graded.
 */
export const BRANCH_IDS: Record<Branch, string | null> = {
  dev: "br-damp-recipe-bg8nfc6c",
  "step-07": "br-fragrant-star-bgrx0yb1",
  enterprise: "br-misty-field-bhvu1ykk",
};

/** Every database that holds a customer's data: the shared one, then the dedicated ones. */
export const LIVE_BRANCHES: readonly Branch[] = ["step-07", "enterprise"];
