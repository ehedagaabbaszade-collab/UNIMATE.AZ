"use client";

import { useI18n } from "@unimate/i18n/react";
import { Button, Card, Dialog, Input, useToast } from "@unimate/ui";
import { useState } from "react";
import { mfaErrorKey } from "@unimate/core";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useAsync } from "@/lib/use-async";

type Enroll = { id: string; qr: string; secret: string };
type Confirm = "factor" | "others" | "all" | null;

/** Security: TOTP two-factor (enroll / verify / remove) and sign-out of other devices. Supabase cannot list other sessions, so none are listed. */
export function SecurityCard() {
  const { t } = useI18n();
  const { toast } = useToast();
  const [enroll, setEnroll] = useState<Enroll | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReturnType<typeof mfaErrorKey> | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const factors = useAsync(async () => {
    const { data, error } = await getBrowserClient().auth.mfa.listFactors();
    if (error) throw error;
    return data.totp; // listFactors().totp contains verified factors only
  }, []);
  const factor = factors.data?.[0];
  const sb = () => getBrowserClient().auth.mfa;

  async function start() {
    setBusy(true);
    setErr(null);
    // Drop abandoned unverified factors so a new enrollment is not blocked by a duplicate friendly name.
    const all = await sb().listFactors();
    for (const f of all.data?.all ?? []) if (f.factor_type === "totp" && f.status === "unverified") await sb().unenroll({ factorId: f.id });
    const { data, error } = await sb().enroll({ factorType: "totp" });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    setCode("");
    setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }

  /** challenge + verify; resolves true on success. Verifying also lifts this session to aal2 (needed to remove a factor). */
  async function check(factorId: string): Promise<boolean> {
    setBusy(true);
    setErr(null);
    const { error } = await sb().challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (error) setErr(mfaErrorKey(error));
    return !error;
  }

  async function verifyEnroll() {
    if (!enroll || !(await check(enroll.id))) return;
    setEnroll(null);
    setCode("");
    factors.reload();
  }

  async function removeFactor() {
    if (!factor || !(await check(factor.id))) return;
    setBusy(true);
    const { error } = await sb().unenroll({ factorId: factor.id });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    setConfirm(null);
    setCode("");
    toast(t("security.removed"), "success");
    factors.reload();
  }

  async function signOutScope(scope: "others" | "global") {
    setBusy(true);
    const { error } = await getBrowserClient().auth.signOut({ scope });
    setBusy(false);
    setConfirm(null);
    if (error) return toast(t("common.genericError"), "error");
    if (scope === "global") window.location.assign("/sign-in");
    else toast(t("security.othersDone"), "success");
  }

  const errText = err && t(err);
  const codeInput = (
    <Input name="totp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} label={t("security.codeLabel")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
  );
  const confirmLabel = t(confirm === "factor" ? "security.remove" : confirm === "all" ? "security.signOutAll" : "security.signOutOthers");
  return (
    <>
      <Card>
        <div className="stack">
          <h2>{t("security.title")}</h2>
          <h3>{t("security.mfaTitle")}</h3>
          {factors.loading ? (
            <p className="um-hint">{t("common.loading")}</p>
          ) : factors.error ? (
            <p className="err-box" role="alert">{t("security.loadFailed")}</p>
          ) : enroll ? (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); void verifyEnroll(); }}>
              <p className="um-hint">{t("security.scanQr")}</p>
              <img src={enroll.qr} alt="" width={176} height={176} style={{ maxWidth: "100%", height: "auto", background: "#fff", padding: 8, borderRadius: 8 }} />
              <p className="um-hint">{t("security.secretLabel")}: <code style={{ overflowWrap: "anywhere" }}>{enroll.secret}</code></p>
              {codeInput}
              {errText ? <p className="err-box" role="alert">{errText}</p> : null}
              <div className="row">
                <Button type="submit" loading={busy} disabled={code.length !== 6}>{t("security.verify")}</Button>
                <Button type="button" variant="secondary" onClick={() => { setEnroll(null); setErr(null); }}>{t("common.cancel")}</Button>
              </div>
            </form>
          ) : factor ? (
            <>
              <p>{t("security.enabled")} ({t("security.factorName")})</p>
              <div><Button variant="danger" onClick={() => { setCode(""); setErr(null); setConfirm("factor"); }}>{t("security.remove")}</Button></div>
            </>
          ) : (
            <>
              <p className="um-hint">{t("security.mfaBody")}</p>
              {errText ? <p className="err-box" role="alert">{errText}</p> : null}
              <div><Button variant="secondary" loading={busy} onClick={() => void start()}>{t("security.enable")}</Button></div>
            </>
          )}
          <h3>{t("security.devicesTitle")}</h3>
          <p className="um-hint">{t("security.devicesBody")}</p>
          <p className="um-hint">{t("security.thisDevice")}: {typeof navigator === "undefined" ? "" : navigator.userAgent}</p>
          <div className="row">
            <Button variant="secondary" onClick={() => setConfirm("others")}>{t("security.signOutOthers")}</Button>
            <Button variant="danger" onClick={() => setConfirm("all")}>{t("security.signOutAll")}</Button>
          </div>
        </div>
      </Card>
      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirmLabel}
        actions={
          <>
            <Button variant="danger" loading={busy} disabled={confirm === "factor" && code.length !== 6} onClick={() => void (confirm === "factor" ? removeFactor() : signOutScope(confirm === "all" ? "global" : "others"))}>
              {confirmLabel}
            </Button>
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
          </>
        }
      >
        {confirm === "factor" ? (
          <div className="stack">
            <p>{t("security.removeBody")}</p>
            {codeInput}
            {errText ? <p className="err-box" role="alert">{errText}</p> : null}
          </div>
        ) : (
          <p>{t(confirm === "all" ? "security.signOutAllBody" : "security.signOutOthersBody")}</p>
        )}
      </Dialog>
    </>
  );
}
