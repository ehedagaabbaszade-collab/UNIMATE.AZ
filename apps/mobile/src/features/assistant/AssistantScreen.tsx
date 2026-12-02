import { AGENT_MODES, type AgentMode } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { EdgeNotice } from "../../components/EdgeNotice";
import { AppText, Button, Input, Notice, Pill, PillRow, Screen, ScreenHeader, useToast } from "../../components/ui";
import { EMPTY_CHAT, assistantKey, chatStoreSchema, findMemoryId, historyTurns, memoryListSchema, type MemoryItem } from "../../lib/assistant";
import type { EdgeError } from "../../lib/edge";
import { askAssistant } from "../../lib/edge-client";
import { useLocalValue } from "../../lib/local-store";
import { unwrap } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { radii, spacing } from "../../theme/tokens";

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** AI assistant chat: mode chips, bubbles, retry, opt-in memory notes with undo. History lives on this device only. */
export function AssistantScreen() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { theme } = useTheme();
  const { user, supabase: sb } = useUser();
  const { toast } = useToast();
  const params = useLocalSearchParams<{ doc?: string; title?: string }>();
  const chat = useLocalValue(assistantKey(user.id), chatStoreSchema, EMPTY_CHAT);
  const [useDoc, setUseDoc] = useState(!!params.doc);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; error: EdgeError } | null>(null);
  const { mode, messages } = chat.value;

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || busy) return;
    const history = historyTurns(messages);
    setFailed(null);
    setText("");
    setBusy(true);
    chat.update((c) => ({ ...c, messages: [...c.messages, { id: uid(), role: "user" as const, content: message }].slice(-200) }));
    const res = await askAssistant({ mode, message, history, ...(useDoc && params.doc ? { documentId: params.doc } : {}), language: locale });
    setBusy(false);
    if (!res.ok) {
      chat.update((c) => ({ ...c, messages: c.messages.slice(0, -1) })); // retry re-adds the user bubble
      return setFailed({ text: message, error: res.error });
    }
    const remembered = res.data.memoryAdded;
    chat.update((c) => ({ ...c, messages: [...c.messages, { id: uid(), role: "assistant" as const, content: res.data.reply, ...(remembered.length ? { remembered } : {}) }].slice(-200) }));
  }

  async function undo(msgId: string, item: MemoryItem) {
    try {
      const rows = memoryListSchema.parse(unwrap(await sb.rpc("ai_memory_list")));
      const id = findMemoryId(rows, item);
      if (id) unwrap(await sb.rpc("ai_memory_delete", { p_id: id }));
      chat.update((c) => ({ ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, remembered: m.remembered?.filter((r) => !(r.category === item.category && r.content === item.content)) } : m)) }));
      toast(t("assistant.undone"), "success");
    } catch {
      toast(t("common.genericError"), "error");
    }
  }

  return (
    <Screen ambient>
      <ScreenHeader title={t("assistant.title")} />
      <PillRow label={t("assistant.title")} value={mode} onChange={(m: AgentMode) => chat.update((c) => ({ ...c, mode: m }))} options={AGENT_MODES.map((m) => ({ value: m, label: t(`assistant.modes.${m}`) }))} role="radiogroup" />
      {params.doc ? <Pill tone={useDoc ? "accent" : "plain"} label={useDoc ? t("assistant.withDoc", { title: params.title ?? "" }) : t("assistant.noDoc")} onPress={() => setUseDoc((v) => !v)} /> : null}
      {!chat.ready ? <ActivityIndicator color={theme.textMuted} /> : null}
      {chat.ready && messages.length === 0 && !busy ? <AppText muted>{t("assistant.empty")}</AppText> : null}
      <View accessibilityLiveRegion="polite" style={{ gap: spacing.md }}>
        {messages.map((m) => {
          const mine = m.role === "user";
          return (
            <View key={m.id} style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "88%", gap: 6 }}>
              <View style={{ backgroundColor: mine ? theme.ink : theme.card, borderRadius: radii.xl - 4, borderCurve: "continuous", paddingVertical: spacing.md, paddingHorizontal: spacing.lg }}>
                <Text selectable maxFontSizeMultiplier={1.6} style={{ color: mine ? "#FFFFFF" : theme.text, fontSize: 16, lineHeight: 23 }}>
                  {m.content}
                </Text>
              </View>
              {(m.remembered ?? []).map((r) => (
                <View key={`${r.category}-${r.content}`} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.sm }}>
                  <AppText variant="caption" muted style={{ flexShrink: 1 }}>
                    {t("assistant.memorySaved", { text: r.content })}
                  </AppText>
                  <Button small variant="secondary" title={t("assistant.undo")} onPress={() => void undo(m.id, r)} />
                </View>
              ))}
            </View>
          );
        })}
        {busy ? (
          <View accessibilityLabel={t("assistant.thinking")} style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <ActivityIndicator color={theme.textMuted} />
            <AppText muted>{t("assistant.thinking")}</AppText>
          </View>
        ) : null}
      </View>
      {failed ? (
        <View style={{ gap: spacing.sm }}>
          {failed.error.kind === "provider_not_configured" ? <Notice tone="warning" text={t("assistant.notConfigured")} /> : <EdgeNotice error={failed.error} />}
          {failed.error.kind === "quota_exceeded" ? <Button small variant="secondary" title={t("assistant.plans")} onPress={() => router.push("/plans")} /> : null}
          <Button small variant="secondary" title={t("common.retry")} onPress={() => void send(failed.text)} />
        </View>
      ) : null}
      <Input label={t("assistant.placeholder")} value={text} onChangeText={setText} multiline maxLength={4000} placeholder={t("assistant.placeholder")} />
      <Button title={t("assistant.send")} onPress={() => void send(text)} loading={busy} disabled={!text.trim()} />
      {messages.length > 0 ? <Button small variant="secondary" title={t("assistant.clear")} onPress={() => chat.update((c) => ({ ...c, messages: [] }))} /> : null}
    </Screen>
  );
}
