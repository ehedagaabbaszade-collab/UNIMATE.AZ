import { useI18n } from "@unimate/i18n/react";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import { AppText, Button, Card, Input, Notice, Screen } from "../../components/ui";
import { mfaErrorKey, mfaRoute } from "@unimate/core";
import { useSession } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";

/** Wraps the signed-in area: a user with a verified TOTP factor and an aal1 session must enter a code first. */
export function MfaGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const { state, supabase: sb, signOut } = useSession();
  const uid = state.status === "signed-in" ? state.user.id : null;
  const [status, setStatus] = useState<"checking" | "challenge" | "error" | "ok">("checking");
  const [attempt, setAttempt] = useState(0);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReturnType<typeof mfaErrorKey> | null>(null);

  useEffect(() => {
    if (!uid || !sb) return setStatus("checking");
    let live = true;
    void (async () => {
      const [aal, list] = await Promise.all([sb.auth.mfa.getAuthenticatorAssuranceLevel(), sb.auth.mfa.listFactors()]);
      if (!live) return;
      // Fail closed: any error blocks with a retry. The server also enforces MFA (RLS + RPC helper); this gate is the client half.
      if (aal.error || list.error) return setStatus("error");
      const id = list.data?.totp[0]?.id ?? null;
      setFactorId(id);
      if (mfaRoute(aal.data) !== "challenge") return setStatus("ok");
      setStatus(id ? "challenge" : "error");
    })();
    return () => {
      live = false;
    };
  }, [uid, sb, attempt]);

  async function submit() {
    if (!sb || !factorId) return;
    setBusy(true);
    setErr(null);
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (error) return setErr(mfaErrorKey(error));
    setStatus("ok");
  }

  if (!uid || status === "ok") return <>{children}</>;
  if (status === "checking")
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.bg }}>
        <ActivityIndicator color={theme.active} />
      </View>
    );
  if (status === "error")
    return (
      <Screen>
        <Card>
          <Notice text={t("security.checkFailed")} />
          <Button title={t("security.retry")} onPress={() => { setStatus("checking"); setAttempt((n) => n + 1); }} />
          <Button title={t("security.signOutInstead")} variant="secondary" onPress={() => void signOut()} />
        </Card>
      </Screen>
    );
  return (
    <Screen>
      <Card>
        <AppText variant="title" accessibilityRole="header">{t("security.challengeTitle")}</AppText>
        <AppText muted>{t("security.challengeBody")}</AppText>
        {err ? <Notice text={t(err)} /> : null}
        <Input label={t("security.codeLabel")} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ""))} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" textContentType="oneTimeCode" autoFocus />
        <Button title={t("security.verify")} onPress={submit} loading={busy} disabled={code.length !== 6} />
        <Button title={t("security.signOutInstead")} variant="secondary" onPress={() => void signOut()} />
      </Card>
    </Screen>
  );
}
