import { MEMORY_CATEGORIES, type MemoryCategory } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { useState } from "react";
import { Platform, Switch, View } from "react-native";
import { AppText, Button, Card, Dialog, EmptyState, ErrorState, Input, Notice, PillRow, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import { groupMemories, memoryListSchema, type MemoryRow } from "../../lib/assistant";
import { unwrap, useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { radii, spacing } from "../../theme/tokens";

type Dlg = { kind: "edit"; row: MemoryRow } | { kind: "add" } | { kind: "clear"; category: MemoryCategory | null } | null;

/** Profile > AI memory: opt-in switch, notes grouped by category, add / edit / delete / clear. */
export function AiMemoryScreen() {
  const { t } = useI18n();
  const { user, supabase: sb } = useUser();
  const { toast } = useToast();
  const data = useAsync(async () => {
    const [enabled, rows] = await Promise.all([sb.rpc("ai_memory_status"), sb.rpc("ai_memory_list")]);
    return { enabled: unwrap(enabled) === true, rows: memoryListSchema.parse(unwrap(rows)) };
  }, [user.id]);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [text, setText] = useState("");
  const [cat, setCat] = useState<MemoryCategory>("other");
  const [busy, setBusy] = useState(false);

  /** Runs one RPC, then reloads; a failure (e.g. the 100-note limit) is shown, never swallowed. */
  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>, ok?: string) {
    setBusy(true);
    const { error } = await fn();
    setBusy(false);
    if (error) return toast(/limit/i.test(error.message) ? t("assistant.memory.limit") : t("common.genericError"), "error");
    setDlg(null);
    if (ok) toast(ok, "success");
    data.reload();
  }

  const open = (d: Dlg) => {
    setText(d?.kind === "edit" ? d.row.content : "");
    setCat("other");
    setDlg(d);
  };
  const toggle = (on: boolean) => void run(() => sb.rpc("ai_memory_set_enabled", { p_enabled: on, p_platform: Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "unknown" }), t(on ? "assistant.memory.turnedOn" : "assistant.memory.turnedOff"));
  const submit = () => {
    if (dlg?.kind === "edit") void run(() => sb.rpc("ai_memory_update", { p_id: dlg.row.id, p_content: text }), t("assistant.memory.saved"));
    else if (dlg?.kind === "add") void run(() => sb.rpc("ai_memory_add", { p_category: cat, p_content: text }), t("assistant.memory.saved"));
    else if (dlg?.kind === "clear") void run(() => sb.rpc("ai_memory_clear", { p_category: dlg.category }), t("assistant.memory.deleted"));
  };

  const d = data.data;
  const groups = d ? groupMemories(d.rows) : [];
  return (
    <Screen ambient>
      <ScreenHeader title={t("assistant.memory.title")} />
      <Card style={{ borderRadius: radii.xxl }}>
        <AppText variant="label">{t("assistant.memory.heading")}</AppText>
        <AppText muted variant="caption">
          {t("assistant.memory.intro")}
        </AppText>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
          <AppText style={{ flex: 1 }}>{t("assistant.memory.toggle")}</AppText>
          <Switch value={d?.enabled ?? false} disabled={!d || busy} onValueChange={toggle} accessibilityLabel={t("assistant.memory.toggle")} />
        </View>
      </Card>
      {data.loading && !d ? <Skeleton height={80} /> : null}
      {data.error && !d ? <ErrorState title={t("common.genericError")} action={<Button title={t("common.retry")} onPress={data.reload} />} /> : null}
      {d && !d.enabled && d.rows.length > 0 ? <Notice tone="info" text={t("assistant.memory.offNote")} /> : null}
      {d && d.rows.length === 0 ? <EmptyState title={t("assistant.memory.empty")} /> : null}
      {groups.map((g) => (
        <Card key={g.category} style={{ borderRadius: radii.xxl }}>
          <AppText variant="label">{t(`assistant.memory.categories.${g.category}`)}</AppText>
          {g.items.map((r) => (
            <View key={r.id} style={{ gap: spacing.sm }}>
              <AppText>{r.content}</AppText>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                <Button small variant="secondary" title={t("assistant.memory.edit")} onPress={() => open({ kind: "edit", row: r })} />
                <Button small variant="secondary" title={t("assistant.memory.delete")} onPress={() => void run(() => sb.rpc("ai_memory_delete", { p_id: r.id }), t("assistant.memory.deleted"))} />
              </View>
            </View>
          ))}
          <Button small variant="danger" title={t("assistant.memory.clearCategory")} onPress={() => open({ kind: "clear", category: g.category })} />
        </Card>
      ))}
      {d?.enabled ? <Button title={t("assistant.memory.add")} variant="secondary" onPress={() => open({ kind: "add" })} /> : null}
      {d && d.rows.length > 0 ? <Button title={t("assistant.memory.clearAll")} variant="danger" onPress={() => open({ kind: "clear", category: null })} /> : null}
      <Dialog
        open={dlg !== null}
        onClose={() => setDlg(null)}
        title={dlg?.kind === "clear" ? t("assistant.memory.confirmTitle") : dlg?.kind === "edit" ? t("assistant.memory.edit") : t("assistant.memory.add")}
        actions={
          <>
            <Button title={dlg?.kind === "clear" ? t("assistant.memory.delete") : t("common.save")} variant={dlg?.kind === "clear" ? "danger" : "primary"} onPress={submit} loading={busy} disabled={dlg?.kind !== "clear" && !text.trim()} />
            <Button title={t("common.cancel")} variant="secondary" onPress={() => setDlg(null)} />
          </>
        }
      >
        {dlg?.kind === "clear" ? (
          <AppText>{t("assistant.memory.confirmBody")}</AppText>
        ) : (
          <>
            {dlg?.kind === "add" ? <PillRow label={t("assistant.memory.category")} value={cat} onChange={setCat} options={MEMORY_CATEGORIES.map((c) => ({ value: c, label: t(`assistant.memory.categories.${c}`) }))} role="radiogroup" /> : null}
            <Input label={t("assistant.memory.addPlaceholder")} value={text} onChangeText={setText} multiline maxLength={500} />
          </>
        )}
      </Dialog>
    </Screen>
  );
}
