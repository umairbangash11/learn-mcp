import { describe, expect, it } from "vitest";
import { checkBranchId, connectDirect, parseConnectionString } from "../../db/connect.ts";

const parse = (text: string) => parseConnectionString(text, ".dev.vars");

describe("parseConnectionString", () => {
  it("finds DATABASE_URL among the other values, with or without quotes", () => {
    const url = "postgresql://ola:pw@ep-example.neon.tech/neondb?sslmode=require&channel_binding=require";
    expect(parse(`BETTER_AUTH_SECRET=abc\nDATABASE_URL=${url}\n`)).toBe(url);
    expect(parse(`DATABASE_URL="${url}"`)).toBe(url);
  });

  it("explains what is wrong without repeating the value", () => {
    expect(() => parse("BETTER_AUTH_SECRET=abc")).toThrow(".dev.vars has no DATABASE_URL line.");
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
const STEP_06 = "br-step-06-example";

describe("checkBranchId", () => {
  it("accepts only the confirmed dev branch", () => {
    expect(() => checkBranchId("dev", DEV, DEV)).not.toThrow();
    expect(() => checkBranchId("dev", "br-some-other-branch", DEV)).toThrow(/^Stopped, nothing was changed.*br-some-other-branch/);
    expect(() => checkBranchId("dev", null, DEV)).toThrow("isn't on Neon");
  });

  it("never mixes up dev and step-06", () => {
    expect(() => checkBranchId("step-06", STEP_06, STEP_06)).not.toThrow();
    expect(() => checkBranchId("step-06", DEV, STEP_06)).toThrow("Stopped, nothing was changed.");
    expect(() => checkBranchId("dev", STEP_06, DEV)).toThrow("Stopped, nothing was changed.");
  });

  it("refuses step 5's branches, which are still being graded", () => {
    for (const branch of ["dev", "step-06"] as const) {
      for (const step5 of ["br-icy-dream-bgkkoytg", "br-solitary-forest-bg588l0d"]) {
        expect(() => checkBranchId(branch, step5)).toThrow("Stopped, nothing was changed.");
      }
    }
  });

  it("knows step 06's own branch", () => {
    expect(() => checkBranchId("step-06", "br-holy-wind-bgiwfj39")).not.toThrow();
  });

  it("refuses a branch whose ID isn't confirmed", () => {
    expect(() => checkBranchId("dev", DEV, null)).toThrow("no confirmed ID yet");
  });

  // Replace this test when the dev branch's ID is filled in.
  it("doesn't connect to dev until its ID is filled in", async () => {
    await expect(connectDirect("dev")).rejects.toThrow("no confirmed ID yet");
  });
});
