/** Pure MFA helpers shared in shape by web and mobile (shared by web and mobile). */
export interface Aal {
  currentLevel: string | null;
  nextLevel: string | null;
}

/** nextLevel is aal2 exactly when the user has a verified factor; challenge until the session itself is aal2. Unknown (null) fails closed. */
export const mfaRoute = (a: Aal | null | undefined): "challenge" | "app" => (!a || (a.nextLevel === "aal2" && a.currentLevel !== "aal2") ? "challenge" : "app");

/** Maps a Supabase auth error to a security.* message key. */
export function mfaErrorKey(e: { message?: string; code?: string }): "security.mfaDisabled" | "security.invalidCode" | "common.genericError" {
  const s = `${e.code ?? ""} ${e.message ?? ""}`;
  if (/not_enabled|mfa.*disabled|disabled.*mfa/i.test(s)) return "security.mfaDisabled";
  if (/verification_failed|invalid.*(totp|code)|mfa_challenge_expired/i.test(s)) return "security.invalidCode";
  return "common.genericError";
}
