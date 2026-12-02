import { useI18n } from "@unimate/i18n/react";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { LoadError } from "../../components/LoadError";
import { AppText, Badge, Button, Card, EmptyState, Input, PressableScale, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { spacing } from "../../theme/tokens";
import { validatePartner } from "./forms";
import { useStartChat } from "./hooks";
import { Avatar, Chips, useCampusError } from "./parts";
import { PARTNER_DAYS, PARTNER_LEVELS, PARTNER_MODES, matchTier, spGetMine, spMatches, spSetActive, spUpsert, type PartnerMatch, type PartnerProfile } from "./social-api";

function ProfileForm({ initial, onSaved, onCancel }: { initial: PartnerProfile | null; onSaved: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const { toast } = useToast();
  const onError = useCampusError();
  const { supabase: sb } = useUser();
  const [subjects, setSubjects] = useState<string[]>(initial?.subjects ?? []);
  const [draft, setDraft] = useState("");
  const [goals, setGoals] = useState(initial?.goals ?? "");
  const [days, setDays] = useState<string[]>(initial?.availability ?? []);
  const [mode, setMode] = useState<string>(initial?.mode ?? "both");
  const [level, setLevel] = useState<string>(initial?.level ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const tk = t as (k: string) => string; // error keys come from forms.ts (campus.partner.err.*)
  const addSubject = () => {
    const s = draft.trim();
    if (s && !subjects.some((x) => x.toLowerCase() === s.toLowerCase())) setSubjects((a) => [...a, s]);
    setDraft("");
  };
  async function save() {
    const r = validatePartner({ subjects, goals, availability: days, mode, level });
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await spUpsert(sb, r.value);
      toast(t("campus.partner.saved"), "success");
      onSaved();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <AppText variant="heading">{t("campus.partner.formTitle")}</AppText>
      <View style={{ gap: spacing.sm }}>
        <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "flex-end" }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Input label={t("campus.partner.subjects")} value={draft} onChangeText={setDraft} placeholder={t("campus.partner.subjectPlaceholder")} maxLength={60} onSubmitEditing={addSubject} returnKeyType="done" {...(errors.subjects ? { error: tk(errors.subjects) } : { hint: t("campus.partner.subjectsHint") })} />
          </View>
          <Button small variant="secondary" title={t("campus.partner.addSubject")} disabled={!draft.trim() || subjects.length >= 8} onPress={addSubject} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {subjects.map((s) => (
            <PressableScale key={s} onPress={() => setSubjects((a) => a.filter((x) => x !== s))} accessibilityRole="button" accessibilityLabel={t("campus.partner.removeSubject", { name: s })} style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: "center", borderRadius: 22, backgroundColor: theme.primarySoft }}>
              <AppText variant="label" style={{ color: theme.active }}>
                {s} ✕
              </AppText>
            </PressableScale>
          ))}
        </View>
      </View>
      <Input label={t("campus.partner.goals")} value={goals} onChangeText={setGoals} multiline maxLength={500} style={{ minHeight: 70, textAlignVertical: "top" }} error={errors.goals ? tk(errors.goals) : undefined} />
      <AppText variant="label">{t("campus.partner.availability")}</AppText>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }} accessibilityLabel={t("campus.partner.availability")}>
        {PARTNER_DAYS.map((d) => {
          const on = days.includes(d);
          return (
            <PressableScale key={d} onPress={() => setDays((a) => (on ? a.filter((x) => x !== d) : [...a, d]))} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={{ minHeight: 44, minWidth: 48, paddingHorizontal: 12, alignItems: "center", justifyContent: "center", borderRadius: 22, borderWidth: 1, borderColor: on ? theme.active : theme.border, backgroundColor: on ? theme.primarySoft : "transparent" }}>
              <AppText variant="label" style={{ color: on ? theme.active : theme.text }}>
                {t(`campus.partner.day.${d}`)}
              </AppText>
            </PressableScale>
          );
        })}
      </View>
      <AppText variant="label">{t("campus.partner.modeLabel")}</AppText>
      <Chips label={t("campus.partner.modeLabel")} value={mode} onChange={setMode} options={PARTNER_MODES.map((m) => ({ value: m as string, label: t(`campus.partner.mode.${m}`) }))} />
      <AppText variant="label">{t("campus.partner.levelLabel")}</AppText>
      <Chips label={t("campus.partner.levelLabel")} value={level} onChange={setLevel} options={[{ value: "", label: t("campus.partner.level.none") }, ...PARTNER_LEVELS.map((l) => ({ value: l as string, label: t(`campus.partner.level.${l}`) }))]} />
      <Button title={t("campus.partner.save")} loading={busy} onPress={() => void save()} />
      {onCancel ? <Button variant="ghost" title={t("common.cancel")} onPress={onCancel} /> : null}
    </Card>
  );
}

function MatchCard({ m }: { m: PartnerMatch }) {
  const { t } = useI18n();
  const router = useRouter();
  const onError = useCampusError();
  const { supabase: sb } = useUser();
  const chat = useStartChat(sb, onError);
  const name = m.display_name ?? t("campus.post.anonymousAuthor");
  const tier = matchTier(m.score);
  return (
    <Card>
      <PressableScale onPress={() => router.push(`/campus/user/${m.user_id}`)} accessibilityRole="link" accessibilityLabel={name} style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: 48 }}>
        <Avatar uri={m.avatar_url} name={name} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontWeight: "600" }} numberOfLines={1}>
            {name}
          </AppText>
          <AppText variant="caption" muted numberOfLines={2}>
            {[m.university_name, m.major_name].filter(Boolean).join(" · ")}
          </AppText>
        </View>
      </PressableScale>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <Badge tone={tier === "high" ? "success" : tier === "good" ? "info" : "neutral"}>{t(`campus.partner.tier.${tier}`)}</Badge>
      </View>
      {m.shared_subjects.length ? (
        <View style={{ gap: 4 }}>
          <AppText variant="caption" muted>
            {t("campus.partner.shared")}
          </AppText>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {m.shared_subjects.map((s) => (
              <Badge key={s} tone="neutral">
                {s}
              </Badge>
            ))}
          </View>
        </View>
      ) : null}
      <Button small title={t("campus.partner.connect")} loading={chat.busy} onPress={() => void chat.start(m.user_id)} />
    </Card>
  );
}

export function PartnerScreen() {
  const { t } = useI18n();
  const onError = useCampusError();
  const { supabase: sb } = useUser();
  const mine = useAsync(() => spGetMine(sb), [sb]);
  const p = mine.data;
  const matches = useAsync(() => spMatches(sb), [sb, p?.active], !!p?.active);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (!p) return;
    setBusy(true);
    try {
      await spSetActive(sb, !p.active);
      mine.reload();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  const saved = () => {
    setEditing(false);
    mine.reload();
    matches.reload();
  };
  return (
    <Screen>
      <ScreenHeader title={t("campus.partner.title")} />
      {mine.loading && p === undefined ? (
        <Skeleton height={160} />
      ) : mine.error && p === undefined ? (
        <LoadError onRetry={mine.reload} />
      ) : !p || editing ? (
        <>
          {!p ? <AppText muted>{t("campus.partner.intro")}</AppText> : null}
          <ProfileForm initial={p ?? null} onSaved={saved} {...(p ? { onCancel: () => setEditing(false) } : {})} />
        </>
      ) : (
        <>
          <Card>
            <AppText variant="heading">{t(p.active ? "campus.partner.active" : "campus.partner.paused")}</AppText>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button small variant={p.active ? "secondary" : "primary"} title={t(p.active ? "campus.partner.pause" : "campus.partner.resume")} loading={busy} onPress={() => void toggle()} />
              <Button small variant="ghost" title={t("campus.partner.edit")} onPress={() => setEditing(true)} />
            </View>
          </Card>
          <AppText variant="heading">{t("campus.partner.matches")}</AppText>
          {!p.active ? (
            <EmptyState title={t("campus.partner.paused")} description={t("campus.partner.pausedNote")} />
          ) : matches.loading && !matches.data ? (
            <Skeleton height={130} />
          ) : matches.error && !matches.data ? (
            <LoadError onRetry={matches.reload} />
          ) : (matches.data ?? []).length === 0 ? (
            <EmptyState title={t("campus.partner.matchesEmpty")} description={t("campus.partner.matchesEmptyBody")} />
          ) : (
            <View style={{ gap: spacing.md }}>
              {(matches.data ?? []).map((m) => (
                <MatchCard key={m.user_id} m={m} />
              ))}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}
