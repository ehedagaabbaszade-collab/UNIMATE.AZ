import { describe, expect, it } from "vitest";
import { mfaErrorKey, mfaRoute } from "./mfa";

describe("mfaRoute", () => {
  it("challenges when a verified factor exists and the session is aal1", () => {
    expect(mfaRoute({ currentLevel: "aal1", nextLevel: "aal2" })).toBe("challenge");
  });
  it("lets through aal2, no factor, or unknown", () => {
    expect(mfaRoute({ currentLevel: "aal2", nextLevel: "aal2" })).toBe("app");
    expect(mfaRoute({ currentLevel: "aal1", nextLevel: "aal1" })).toBe("app");
  });
  it("fails closed when the level is unknown", () => {
    expect(mfaRoute(null)).toBe("challenge");
  });
});

describe("mfaErrorKey", () => {
  it("maps errors", () => {
    expect(mfaErrorKey({ code: "mfa_totp_enroll_not_enabled" })).toBe("security.mfaDisabled");
    expect(mfaErrorKey({ code: "mfa_verification_failed" })).toBe("security.invalidCode");
    expect(mfaErrorKey({ message: "boom" })).toBe("common.genericError");
  });
});
