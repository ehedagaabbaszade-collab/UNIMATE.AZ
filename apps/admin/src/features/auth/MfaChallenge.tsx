"use client";

import { useT } from "@unimate/i18n/react";
import { Button, Input } from "@unimate/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { safeNext } from "../../lib/guard";
import { mfaErrorKey, staffMfaRoute } from "../../lib/mfa";
import { getBrowserClient } from "../../lib/supabase/browser";

/** Second step for staff with a verified TOTP factor (the proxy sends aal1 sessions here). */
export function MfaChallenge({ next }: { next?: string }) {
  const t = useT();
  const router = useRouter();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReturnType<typeof mfaErrorKey> | null>(null);
  const go = (to: string) => {
    router.replace(to);
    router.refresh();
  };

  useEffect(() => {
    const sb = getBrowserClient().auth.mfa;
    void (async () => {
      const [aal, list] = await Promise.all([sb.getAuthenticatorAssuranceLevel(), sb.listFactors()]);
      if (aal.error || list.error) return setErr("common.genericError");
      const route = staffMfaRoute(aal.data);
      if (route === "app") return go(safeNext(next));
      if (route === "enroll") return go("/mfa/enroll");
      setFactorId(list.data.totp[0]?.id ?? null);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setBusy(true);
    setErr(null);
    const { error } = await getBrowserClient().auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    go(safeNext(next));
  }

  async function signOut() {
    await getBrowserClient().auth.signOut();
    go("/sign-in");
  }

  return (
    <form onSubmit={submit} noValidate className="stack">
      <div>
        <h1>{t("security.challengeTitle")}</h1>
        <p className="um-muted">{t("security.challengeBody")}</p>
      </div>
      {err ? <p className="err-box" role="alert">{t(err)}</p> : null}
      <Input name="totp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus label={t("security.codeLabel")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
      <Button type="submit" block loading={busy} disabled={!factorId || code.length !== 6}>{t("security.verify")}</Button>
      <Button type="button" variant="secondary" block onClick={() => void signOut()}>{t("security.signOutInstead")}</Button>
    </form>
  );
}
