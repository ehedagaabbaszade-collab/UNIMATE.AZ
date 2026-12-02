import { useI18n } from "@unimate/i18n/react";
import { useState } from "react";
import { Platform, Share } from "react-native";
import { AppText, Button, Card, Dialog, Input, Notice, useToast } from "../../components/ui";
import { mfaErrorKey } from "@unimate/core";
import { useAsync } from "../../lib/use-async";
import { radii } from "../../theme/tokens";
import { useUser } from "../../state/session";

type Enroll = { id: string; secret: string };
type Confirm = "factor" | "others" | "all" | null;

/** Security: TOTP two-factor (enroll / verify / remove) and sign-out of other devices. Supabase cannot list other sessions, so none are listed. */
export function SecurityCard() {
  const { t } = useI18n();
  const { supabase: sb } = useUser();
  const { toast } = useToast();
  const [enroll, setEnroll] = useState<Enroll | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReturnType<typeof mfaErrorKey> | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const factors = useAsync(async () => {
    const { data, error } = await sb.auth.mfa.listFactors();
    if (error) throw error;
    return data.totp; // verified factors only
  }, []);
  const factor = factors.data?.[0];
  const mfa = sb.auth.mfa;

  async function start() {
    setBusy(true);
    setErr(null);
    // Drop abandoned unverified factors so a new enrollment is not blocked by a duplicate friendly name.
    const all = await mfa.listFactors();
    for (const f of all.data?.all ?? []) if (f.factor_type === "totp" && f.status === "unverified") await mfa.unenroll({ factorId: f.id });
    const { data, error } = await mfa.enroll({ factorType: "totp" });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    setCode("");
    setEnroll({ id: data.id, secret: data.totp.secret });
  }

  /** challenge + verify; also lifts this session to aal2 (needed to remove a factor). */
  async function check(factorId: string): Promise<boolean> {
    setBusy(true);
    setErr(null);
    const { error } = await mfa.challengeAndVerify({ factorId, code: code.trim() });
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
    const { error } = await mfa.unenroll({ factorId: factor.id });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    setConfirm(null);
    setCode("");
    toast(t("security.removed"), "success");
    factors.reload();
  }

  async function signOutScope(scope: "others" | "global") {
    setBusy(true);
    const { error } = await sb.auth.signOut({ scope });
    setBusy(false);
    setConfirm(null);
    if (error) return toast(t("common.genericError"), "error");
    if (scope === "others") toast(t("security.othersDone"), "success"); // global: the session listener swaps to the sign-in screen
  }

  const errText = err ? t(err) : null;
  const confirmLabel = t(confirm === "factor" ? "security.remove" : confirm === "all" ? "security.signOutAll" : "security.signOutOthers");
  const codeInput = <Input label={t("security.codeLabel")} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ""))} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" textContentType="oneTimeCode" />;
  return (
    <>
      <Card style={{ borderRadius: radii.xxl }}>
        <AppText variant="label">{t("security.mfaTitle")}</AppText>
        {factors.loading ? (
          <AppText muted variant="caption">{t("common.loading")}</AppText>
        ) : factors.error ? (
          <Notice text={t("security.loadFailed")} />
        ) : enroll ? (
          <>
            <AppText muted variant="caption">{t("security.scanQr")}</AppText>
            <AppText muted variant="caption">{t("security.secretLabel")}</AppText>
            <AppText selectable style={{ fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) }}>{enroll.secret}</AppText>
            <Button title={t("security.copySecret")} variant="secondary" onPress={() => void Share.share({ message: enroll.secret })} />
            {codeInput}
            {errText ? <Notice text={errText} /> : null}
            <Button title={t("security.verify")} onPress={verifyEnroll} loading={busy} disabled={code.length !== 6} />
            <Button title={t("common.cancel")} variant="secondary" onPress={() => { setEnroll(null); setErr(null); }} />
          </>
        ) : factor ? (
          <>
            <AppText>{t("security.enabled")} ({t("security.factorName")})</AppText>
            <Button title={t("security.remove")} variant="danger" onPress={() => { setCode(""); setErr(null); setConfirm("factor"); }} />
          </>
        ) : (
          <>
            <AppText muted variant="caption">{t("security.mfaBody")}</AppText>
            {errText ? <Notice text={errText} /> : null}
            <Button title={t("security.enable")} variant="secondary" onPress={start} loading={busy} />
          </>
        )}
      </Card>
      <Card style={{ borderRadius: radii.xxl }}>
        <AppText variant="label">{t("security.devicesTitle")}</AppText>
        <AppText muted variant="caption">{t("security.devicesBody")}</AppText>
        <AppText muted variant="caption">{t("security.thisDevice")}: {Platform.OS} {String(Platform.Version)}</AppText>
        <Button title={t("security.signOutOthers")} variant="secondary" onPress={() => setConfirm("others")} />
        <Button title={t("security.signOutAll")} variant="danger" onPress={() => setConfirm("all")} />
      </Card>
      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirmLabel}
        actions={
          <>
            <Button title={confirmLabel} variant="danger" loading={busy} disabled={confirm === "factor" && code.length !== 6} onPress={() => void (confirm === "factor" ? removeFactor() : signOutScope(confirm === "all" ? "global" : "others"))} />
            <Button title={t("common.cancel")} variant="secondary" onPress={() => setConfirm(null)} />
          </>
        }
      >
        {confirm === "factor" ? (
          <>
            <AppText>{t("security.removeBody")}</AppText>
            {codeInput}
            {errText ? <Notice text={errText} /> : null}
          </>
        ) : (
          <AppText>{t(confirm === "all" ? "security.signOutAllBody" : "security.signOutOthersBody")}</AppText>
        )}
      </Dialog>
    </>
  );
}
