import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant/context";
import { envelopeOf } from "../src/tenant/envelope";
import { tenantKey, tenantObjectName } from "../src/tenant/names";

const ctx: TenantContext = { orgId: "office-1", userId: "user-1", role: "admin", route: { tier: "shared", binding: "HYPERDRIVE" }, requestId: "request-1" };

describe("tenant names", () => {
  it("start with the company, so the same name in two companies is two entries", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:office-1:settings");
    expect(tenantKey(ctx, "rates", "2027")).toBe("org:office-1:rates:2027");
    expect(tenantKey({ orgId: "office-2" }, "settings")).not.toBe(tenantKey(ctx, "settings"));
  });

  it("give each user one object in each company", () => {
    expect(tenantObjectName(ctx)).toBe("org:office-1:user:user-1");
    expect(tenantObjectName({ ...ctx, orgId: "office-2" })).not.toBe(tenantObjectName(ctx));
    expect(tenantObjectName({ ...ctx, userId: "user-2" })).not.toBe(tenantObjectName(ctx));
  });

  it("refuse parts that could make two names look the same", () => {
    for (const part of ["", "a:b", ":"]) {
      expect(() => tenantKey(ctx, part), part).toThrow("can't be empty or contain a colon");
      expect(() => tenantKey({ orgId: part }, "settings"), part).toThrow();
      expect(() => tenantObjectName({ ...ctx, userId: part }), part).toThrow();
    }
  });
});

describe("the tenant envelope", () => {
  it("carries the company, user and request, but no role or database, which may change before the work runs", () => {
    expect(envelopeOf(ctx)).toEqual({ orgId: "office-1", userId: "user-1", requestId: "request-1" });
  });
});
