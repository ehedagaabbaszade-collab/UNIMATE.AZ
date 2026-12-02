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

import { mfaAfterRole, mfaBeforeRole } from "./mfa";
describe("proxy ordering", () => {
  it("challenge is decided before the role read, regardless of role", () => expect(mfaBeforeRole("challenge")).toBe("/mfa"));
  it("enroll/app do not redirect before the role read", () => {
    expect(mfaBeforeRole("enroll")).toBeNull();
    expect(mfaBeforeRole("app")).toBeNull();
  });
  it("staff with no factor -> enroll; non-staff -> no forced enroll", () => {
    expect(mfaAfterRole("enroll", true, "/users")).toBe("/mfa/enroll");
    expect(mfaAfterRole("enroll", false, "/users")).toBeNull();
    expect(mfaAfterRole("app", true, "/users")).toBeNull();
  });
  it("non-staff on the enroll page is sent to access-denied; staff stay", () => {
    expect(mfaAfterRole("enroll", false, "/mfa/enroll")).toBe("/access-denied");
    expect(mfaAfterRole("enroll", true, "/mfa/enroll")).toBeNull();
  });
});
