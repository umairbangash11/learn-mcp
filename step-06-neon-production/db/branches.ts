export type Branch = "dev" | "step-06";

/**
 * This step's Neon branches: `step-06` is the live one, and `dev` (named step-06-dev
 * in Neon, because step 5 has a branch called dev) is for trying
 * things out. An ID isn't a secret. It proves that an address leads to the right
 * branch, so every other branch, production included, is refused.
 *
 * null means the branch isn't confirmed yet, so every connection to it is refused.
 * Never put step 5's IDs here: its branches are still graded.
 */
export const BRANCH_IDS: Record<Branch, string | null> = {
  dev: "br-sparkling-feather-bgxzjbpq",
  "step-06": "br-holy-wind-bgiwfj39",
};
