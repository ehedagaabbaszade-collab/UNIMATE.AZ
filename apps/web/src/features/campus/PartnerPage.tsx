"use client";

import { useI18n } from "@unimate/i18n/react";
import { Avatar, Badge, Button, Card, EmptyState, ErrorState, Icon, Input, Skeleton, Textarea, useToast } from "@unimate/ui";
import Link from "next/link";
import { useState } from "react";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useAsync } from "@/lib/use-async";
import { validatePartner } from "./forms";
import { useStartChat } from "./hooks";
import { Chips, useCampusError } from "./parts";
import { PARTNER_DAYS, PARTNER_LEVELS, PARTNER_MODES, matchTier, spGetMine, spMatches, spSetActive, spUpsert, type PartnerMatch, type PartnerProfile } from "./social-api";

const sb = () => getBrowserClient();

function ProfileForm({ initial, onSaved, onCancel }: { initial: PartnerProfile | null; onSaved: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const onError = useCampusError();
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
      await spUpsert(sb(), r.value);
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
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 style={{ margin: 0 }}>{t("campus.partner.formTitle")}</h2>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 160px", minWidth: 0 }}>
            <Input
              label={t("campus.partner.subjects")}
              value={draft}
              maxLength={60}
              placeholder={t("campus.partner.subjectPlaceholder")}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addSubject();
                }
              }}
              {...(errors.subjects ? { error: tk(errors.subjects) } : { hint: t("campus.partner.subjectsHint") })}
            />
          </div>
          <Button type="button" variant="secondary" disabled={!draft.trim() || subjects.length >= 8} onClick={addSubject}>
            {t("campus.partner.addSubject")}
          </Button>
        </div>
        <div className="row">
          {subjects.map((s) => (
            <button key={s} type="button" className="cite-chip" aria-label={t("campus.partner.removeSubject", { name: s })} onClick={() => setSubjects((a) => a.filter((x) => x !== s))}>
              {s} <Icon name="close" size={12} />
            </button>
          ))}
        </div>
        <Textarea label={t("campus.partner.goals")} value={goals} maxLength={500} rows={3} onChange={(e) => setGoals(e.target.value)} {...(errors.goals ? { error: tk(errors.goals) } : {})} />
        <strong>{t("campus.partner.availability")}</strong>
        <div role="group" aria-label={t("campus.partner.availability")} className="row">
          {PARTNER_DAYS.map((d) => {
            const on = days.includes(d);
            return (
              <button key={d} type="button" className="cite-chip" aria-pressed={on} onClick={() => setDays((a) => (on ? a.filter((x) => x !== d) : [...a, d]))}>
                {t(`campus.partner.day.${d}`)}
              </button>
            );
          })}
        </div>
        <strong>{t("campus.partner.modeLabel")}</strong>
        <Chips label={t("campus.partner.modeLabel")} value={mode} onChange={setMode} options={PARTNER_MODES.map((m) => ({ value: m as string, label: t(`campus.partner.mode.${m}`) }))} />
        <strong>{t("campus.partner.levelLabel")}</strong>
        <Chips label={t("campus.partner.levelLabel")} value={level} onChange={setLevel} options={[{ value: "", label: t("campus.partner.level.none") }, ...PARTNER_LEVELS.map((l) => ({ value: l as string, label: t(`campus.partner.level.${l}`) }))]} />
        <div className="row">
          <Button type="submit" loading={busy}>
            {t("campus.partner.save")}
          </Button>
          {onCancel ? (
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function MatchCard({ m }: { m: PartnerMatch }) {
  const { t } = useI18n();
  const onError = useCampusError();
  const chat = useStartChat(sb(), onError);
  const name = m.display_name ?? t("campus.post.anonymousAuthor");
  const tier = matchTier(m.score);
  return (
    <Card>
      <div className="stack">
        <Link href={`/campus/user/${m.user_id}`} className="row" aria-label={name}>
          <Avatar name={name} src={m.avatar_url} size={40} />
          <span className="list-item__main">
            <strong>{name}</strong>
            <span className="um-muted">{[m.university_name, m.major_name].filter(Boolean).join(" · ")}</span>
          </span>
        </Link>
        <div className="row">
          <Badge tone={tier === "high" ? "success" : tier === "good" ? "info" : "neutral"}>{t(`campus.partner.tier.${tier}`)}</Badge>
        </div>
        {m.shared_subjects.length ? (
          <div className="stack" style={{ gap: 4 }}>
            <span className="um-muted">{t("campus.partner.shared")}</span>
            <div className="row">
              {m.shared_subjects.map((s) => (
                <Badge key={s}>{s}</Badge>
              ))}
            </div>
          </div>
        ) : null}
        <div className="row">
          <Button size="sm" loading={chat.busy} onClick={() => void chat.start(m.user_id)}>
            {t("campus.partner.connect")}
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function PartnerPage() {
  const { t } = useI18n();
  const onError = useCampusError();
  const mine = useAsync(() => spGetMine(sb()), []);
  const p = mine.data;
  const matches = useAsync(() => spMatches(sb()), [p?.active], !!p?.active);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (!p) return;
    setBusy(true);
    try {
      await spSetActive(sb(), !p.active);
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
    <div className="stack-lg">
      <div className="page-head">
        <p>
          <Link href="/campus">← {t("campus.title")}</Link>
        </p>
        <h1>{t("campus.partner.title")}</h1>
      </div>
      {mine.loading && p === undefined ? (
        <Skeleton height={160} />
      ) : mine.error && p === undefined ? (
        <ErrorState title={t("campus.loadFailed")} action={<Button onClick={mine.reload}>{t("common.retry")}</Button>} />
      ) : !p || editing ? (
        <>
          {!p ? <p className="um-muted">{t("campus.partner.intro")}</p> : null}
          <ProfileForm initial={p ?? null} onSaved={saved} {...(p ? { onCancel: () => setEditing(false) } : {})} />
        </>
      ) : (
        <>
          <Card>
            <div className="stack">
              <h2 style={{ margin: 0 }}>{t(p.active ? "campus.partner.active" : "campus.partner.paused")}</h2>
              <div className="row">
                <Button size="sm" variant={p.active ? "secondary" : "primary"} loading={busy} onClick={() => void toggle()}>
                  {t(p.active ? "campus.partner.pause" : "campus.partner.resume")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                  {t("campus.partner.edit")}
                </Button>
              </div>
            </div>
          </Card>
          <h2 style={{ margin: 0 }}>{t("campus.partner.matches")}</h2>
          {!p.active ? (
            <EmptyState title={t("campus.partner.paused")} description={t("campus.partner.pausedNote")} />
          ) : matches.loading && !matches.data ? (
            <Skeleton height={130} />
          ) : matches.error && !matches.data ? (
            <ErrorState title={t("campus.loadFailed")} action={<Button onClick={matches.reload}>{t("common.retry")}</Button>} />
          ) : (matches.data ?? []).length === 0 ? (
            <EmptyState title={t("campus.partner.matchesEmpty")} description={t("campus.partner.matchesEmptyBody")} />
          ) : (
            <div className="grid-auto">
              {(matches.data ?? []).map((m) => (
                <MatchCard key={m.user_id} m={m} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
