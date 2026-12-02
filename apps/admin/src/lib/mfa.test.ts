import { describe, expect, it } from "vitest";
import { isMfaPath, staffMfaRoute } from "./mfa";

describe("staffMfaRoute", () => {
  it("no verified factor -> enroll", () => expect(staffMfaRoute({ currentLevel: "aal1", nextLevel: "aal1" })).toBe("enroll"));
  it("aal1 + factor -> challenge", () => expect(staffMfaRoute({ currentLevel: "aal1", nextLevel: "aal2" })).toBe("challenge"));
  it("aal2 -> app", () => expect(staffMfaRoute({ currentLevel: "aal2", nextLevel: "aal2" })).toBe("app"));
  it("error/unknown -> challenge (fail closed)", () => {
    expect(staffMfaRoute(null)).toBe("challenge");
    expect(staffMfaRoute(undefined)).toBe("challenge");
  });
  it("matches /mfa paths only", () => {
    expect(isMfaPath("/mfa")).toBe(true);
    expect(isMfaPath("/mfa/enroll")).toBe(true);
    expect(isMfaPath("/mfarx")).toBe(false);
  });
});
