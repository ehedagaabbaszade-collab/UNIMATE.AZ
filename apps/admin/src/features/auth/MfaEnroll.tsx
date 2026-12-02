"use client";

import { useT } from "@unimate/i18n/react";
import { Button, Input } from "@unimate/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { safeNext } from "../../lib/guard";
import { mfaErrorKey, staffMfaRoute } from "../../lib/mfa";
import { getBrowserClient } from "../../lib/supabase/browser";

type Enroll = { id: string; qr: string; secret: string };

/** Mandatory TOTP enrollment for staff without a verified factor (the proxy sends them here). */
export function MfaEnroll({ next }: { next?: string }) {
  const t = useT();
  const router = useRouter();
  const [enroll, setEnroll] = useState<Enroll | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReturnType<typeof mfaErrorKey> | null>(null);
  const started = useRef(false);
  const go = (to: string) => {
    router.replace(to);
    router.refresh();
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const sb = getBrowserClient().auth.mfa;
    void (async () => {
      const aal = await sb.getAuthenticatorAssuranceLevel();
      if (aal.error) return setErr("common.genericError");
      const route = staffMfaRoute(aal.data);
      if (route === "app") return go(safeNext(next));
      if (route === "challenge") return go("/mfa");
      // Drop abandoned unverified factors so a duplicate friendly name does not block enrollment.
      const all = await sb.listFactors();
      for (const f of all.data?.all ?? []) if (f.factor_type === "totp" && f.status === "unverified") await sb.unenroll({ factorId: f.id });
      const { data, error } = await sb.enroll({ factorType: "totp" });
      if (error) return setErr(mfaErrorKey(error));
      setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!enroll) return;
    setBusy(true);
    setErr(null);
    const { error } = await getBrowserClient().auth.mfa.challengeAndVerify({ factorId: enroll.id, code: code.trim() });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    go(safeNext(next)); // verifying lifts the session to aal2
  }

  async function signOut() {
    await getBrowserClient().auth.signOut();
    go("/sign-in");
  }

  return (
    <form onSubmit={submit} noValidate className="stack">
      <div>
        <h1>{t("admin.mfa.enrollTitle")}</h1>
        <p className="um-muted">{t("admin.mfa.enrollBody")}</p>
      </div>
      {err ? <p className="err-box" role="alert">{t(err)}</p> : null}
      {enroll ? (
        <>
          <p className="um-hint">{t("security.scanQr")}</p>
          <img src={enroll.qr} alt="" width={176} height={176} style={{ maxWidth: "100%", height: "auto", background: "#fff", padding: 8, borderRadius: 8 }} />
          <p className="um-hint">{t("security.secretLabel")}: <code style={{ overflowWrap: "anywhere" }}>{enroll.secret}</code></p>
        </>
      ) : null}
      <Input name="totp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} label={t("security.codeLabel")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
      <Button type="submit" block loading={busy} disabled={!enroll || code.length !== 6}>{t("security.verify")}</Button>
      <Button type="button" variant="secondary" block onClick={() => void signOut()}>{t("security.signOutInstead")}</Button>
    </form>
  );
}
