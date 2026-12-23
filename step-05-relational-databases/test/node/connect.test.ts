import { describe, expect, it } from "vitest";
import { checkBranchId, parseConnectionString } from "../../db/connect.ts";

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

describe("checkBranchId", () => {
  it("accepts only the confirmed dev branch", () => {
    expect(() => checkBranchId("dev", "br-icy-dream-bgkkoytg")).not.toThrow();
    expect(() => checkBranchId("dev", "br-some-other-branch")).toThrow(/^Stopped, nothing was changed.*br-some-other-branch/);
    expect(() => checkBranchId("dev", null)).toThrow("isn't on Neon");
  });

  it("never mixes up dev and step-05", () => {
    expect(() => checkBranchId("step-05", "br-solitary-forest-bg588l0d")).not.toThrow();
    expect(() => checkBranchId("step-05", "br-icy-dream-bgkkoytg")).toThrow("Stopped, nothing was changed.");
    expect(() => checkBranchId("dev", "br-solitary-forest-bg588l0d")).toThrow("Stopped, nothing was changed.");
  });
});
