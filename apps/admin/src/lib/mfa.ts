/** Staff MFA policy (pure). Copied in shape from apps/web/src/lib/mfa.ts; admin additionally forces enrollment. */
export interface Aal {
  currentLevel: string | null;
  nextLevel: string | null;
}

/** nextLevel is aal2 exactly when a verified factor exists. No factor -> enroll; aal1 + factor -> challenge; unknown (null/error) fails closed to challenge. */
export const staffMfaRoute = (a: Aal | null | undefined): "enroll" | "challenge" | "app" =>
  !a ? "challenge" : a.currentLevel === "aal2" ? "app" : a.nextLevel === "aal2" ? "challenge" : "enroll";

export const isMfaPath = (pathname: string) => pathname === "/mfa" || pathname.startsWith("/mfa/");

/** Maps a Supabase auth error to a message key. */
export function mfaErrorKey(e: { message?: string; code?: string }): "security.mfaDisabled" | "security.invalidCode" | "common.genericError" {
  const s = `${e.code ?? ""} ${e.message ?? ""}`;
  if (/not_enabled|mfa.*disabled|disabled.*mfa/i.test(s)) return "security.mfaDisabled";
  if (/verification_failed|invalid.*(totp|code)|mfa_challenge_expired/i.test(s)) return "security.invalidCode";
  return "common.genericError";
}
