import { describe, expect, it } from "vitest";
import { checkBranchId, parseConnectionString } from "../../db/connect.ts";

const parse = (text: string) => parseConnectionString(text, "db/.env.dev");

describe("parseConnectionString", () => {
  it("finds DATABASE_URL among the other values, with or without quotes", () => {
    const url = "postgresql://ola:pw@ep-example.neon.tech/neondb?sslmode=require&channel_binding=require";
    expect(parse(`OTHER=abc\nDATABASE_URL=${url}\n`)).toBe(url);
    expect(parse(`DATABASE_URL="${url}"`)).toBe(url);
  });

  it("explains what is wrong without repeating the value", () => {
    expect(() => parse("OTHER=abc")).toThrow("db/.env.dev has no DATABASE_URL line.");
    // Neon's Connect box can also copy a whole psql command.
    let message = "";
    try {
      parse("DATABASE_URL=psql 'postgresql://ola:hunter2@ep-example.neon.tech/neondb'");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("it must start with postgresql://");
    expect(message).not.toContain("hunter2");
  });
});

// Made-up IDs, so these tests don't depend on which Neon branches exist.
const DEV = "br-dev-example";
const STEP_07 = "br-step-07-example";

describe("checkBranchId", () => {
  it("accepts only the confirmed dev branch", () => {
    expect(() => checkBranchId("dev", DEV, DEV)).not.toThrow();
    expect(() => checkBranchId("dev", "br-some-other-branch", DEV)).toThrow(/^Stopped, nothing was changed.*br-some-other-branch/);
    expect(() => checkBranchId("dev", null, DEV)).toThrow("isn't on Neon");
  });

  it("never mixes up dev and step-07", () => {
    expect(() => checkBranchId("step-07", STEP_07, STEP_07)).not.toThrow();
    expect(() => checkBranchId("step-07", DEV, STEP_07)).toThrow("Stopped, nothing was changed.");
    expect(() => checkBranchId("dev", STEP_07, DEV)).toThrow("Stopped, nothing was changed.");
  });

  it("refuses the branches of steps 5 and 6, which are still being graded", () => {
    for (const branch of ["dev", "step-07", "enterprise"] as const) {
      for (const earlier of ["br-icy-dream-bgkkoytg", "br-solitary-forest-bg588l0d", "br-sparkling-feather-bgxzjbpq", "br-holy-wind-bgiwfj39"]) {
        expect(() => checkBranchId(branch, earlier)).toThrow("Stopped, nothing was changed.");
      }
    }
  });

  it("knows step 07's own branches", () => {
    expect(() => checkBranchId("dev", "br-damp-recipe-bg8nfc6c")).not.toThrow();
    expect(() => checkBranchId("step-07", "br-fragrant-star-bgrx0yb1")).not.toThrow();
  });

  it("refuses a branch whose ID isn't confirmed", () => {
    expect(() => checkBranchId("dev", DEV, null)).toThrow("no confirmed ID yet");
  });
});
