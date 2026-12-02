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

/** Step 1 (BEFORE any profiles read: at aal1 with a factor RLS hides the row): a pending challenge wins regardless of role. */
export const mfaBeforeRole = (route: ReturnType<typeof staffMfaRoute>): "/mfa" | null => (route === "challenge" ? "/mfa" : null);
/** Step 2 (role known): staff without a factor must enroll; a non-staff user has no business on the enroll page. */
export const mfaAfterRole = (route: ReturnType<typeof staffMfaRoute>, staff: boolean, pathname: string): "/mfa/enroll" | "/access-denied" | null =>
  pathname === "/mfa/enroll" && !staff ? "/access-denied" : route === "enroll" && staff && !isMfaPath(pathname) ? "/mfa/enroll" : null;
