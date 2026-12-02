import { deleteGpaTerm, gpaHistory, listGpaTerms, saveGpaTerm, type GpaTerm } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { AppText, Button, Card, EmptyState, Input, Notice, SkeletonCard } from "../../components/ui";
import { LoadError } from "../../components/LoadError";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";

export interface GpaSnapshot {
  scaleId: string;
  gpa: number;
  totalCredits: number;
  courses: GpaTerm["courses"];
}

/** Saved terms (server, per account) with cumulative GPA and a simple per-term trend. `snapshot` is the calculator's current valid result. */
export function GpaHistory({ snapshot }: { snapshot: GpaSnapshot | null }) {
  const { t, number } = useI18n();
  const { theme } = useTheme();
  const { user, supabase: sb } = useUser();
  const [terms, setTerms] = useState<GpaTerm[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [label, setLabel] = useState("");
  const [msg, setMsg] = useState<"saved" | "error" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    listGpaTerms(sb).then(setTerms, () => setFailed(true));
  }, [sb]);
  useEffect(load, [load]);

  async function save() {
    if (!snapshot || !label.trim()) return;
    setBusy(true);
    try {
      await saveGpaTerm(sb, user.id, { label, ...snapshot });
      setMsg("saved");
      load();
    } catch {
      setMsg("error");
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    try {
      await deleteGpaTerm(sb, id);
      load();
    } catch {
      setMsg("error");
    }
  }

  const history = gpaHistory(terms ?? []);
  const top = Math.max(4, ...history.map((h) => h.gpa ?? 0));
  const fmt = (n: number | null) => (n === null ? "-" : number(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  return (
    <Card>
      <AppText variant="heading">{t("gpa.history")}</AppText>
      <Input label={t("gpa.termName")} value={label} maxLength={60} onChangeText={(v) => { setLabel(v); setMsg(null); }} />
      <AppText variant="caption" muted>{t("gpa.saveTermHint")}</AppText>
      <Button small variant="secondary" title={t("gpa.saveTerm")} onPress={save} disabled={busy || !snapshot || !label.trim()} />
      {msg === "saved" ? <Notice tone="success" text={t("gpa.termSaved")} /> : null}
      {msg === "error" ? <Notice text={t("common.genericError")} /> : null}

      {failed ? (
        <LoadError onRetry={load} />
      ) : terms === null ? (
        <SkeletonCard lines={2} />
      ) : history.length === 0 ? (
        <EmptyState title={t("gpa.history")} description={t("gpa.historyEmpty")} />
      ) : (
        <>
          <View accessibilityRole="image" accessibilityLabel={t("gpa.trend")} style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, height: 96 }}>
            {history.map((h) => (
              <View key={h.id} style={{ flex: 1, maxWidth: 48, height: `${Math.max(4, ((h.gpa ?? 0) / top) * 100)}%`, backgroundColor: theme.primary, borderRadius: 4 }} />
            ))}
          </View>
          {[...history].reverse().map((h) => (
            <View key={h.id} style={{ gap: 4 }}>
              <AppText variant="heading">{h.label}</AppText>
              <AppText muted>{t("gpa.termRow", { gpa: fmt(h.gpa), credits: number(h.totalCredits) })}</AppText>
              <AppText variant="caption" muted>{t("gpa.cumulative", { gpa: fmt(h.cumulative) })}</AppText>
              <Button small variant="ghost" title={t("gpa.deleteTerm")} onPress={() => remove(h.id)} />
            </View>
          ))}
        </>
      )}
    </Card>
  );
}
