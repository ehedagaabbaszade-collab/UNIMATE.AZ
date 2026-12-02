"use client";

import { deleteGpaTerm, gpaHistory, listGpaTerms, saveGpaTerm, type GpaTerm } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { Button, Card, EmptyState, Input } from "@unimate/ui";
import { useCallback, useEffect, useState } from "react";
import { useUser } from "@/components/user";
import { getBrowserClient } from "@/lib/supabase/browser";

export interface GpaSnapshot {
  scaleId: string;
  gpa: number;
  totalCredits: number;
  courses: GpaTerm["courses"];
}

/** Saved terms (server, per account) with cumulative GPA and a simple per-term trend. `snapshot` is the calculator's current valid result. */
export function GpaHistory({ snapshot }: { snapshot: GpaSnapshot | null }) {
  const { t, number } = useI18n();
  const user = useUser();
  const [terms, setTerms] = useState<GpaTerm[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [label, setLabel] = useState("");
  const [msg, setMsg] = useState<"saved" | "error" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    listGpaTerms(getBrowserClient()).then(setTerms, () => setFailed(true));
  }, []);
  useEffect(load, [load]);

  async function save() {
    if (!snapshot || !label.trim()) return;
    setBusy(true);
    try {
      await saveGpaTerm(getBrowserClient(), user.id, { label, ...snapshot });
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
      await deleteGpaTerm(getBrowserClient(), id);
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
      <div className="stack">
        <h2>{t("gpa.history")}</h2>
        <div className="stack">
          <Input label={t("gpa.termName")} value={label} maxLength={60} onChange={(e) => { setLabel(e.target.value); setMsg(null); }} />
          <p className="um-hint">{t("gpa.saveTermHint")}</p>
          <div>
            <Button variant="secondary" onClick={save} disabled={busy || !snapshot || !label.trim()}>{t("gpa.saveTerm")}</Button>
          </div>
          {msg === "saved" ? <p className="um-muted" role="status">{t("gpa.termSaved")}</p> : null}
          {msg === "error" ? <p className="err-box" role="alert">{t("common.genericError")}</p> : null}
        </div>

        {failed ? (
          <div className="stack">
            <p className="err-box" role="alert">{t("common.syncLoadError")}</p>
            <div><Button variant="secondary" onClick={load}>{t("common.retry")}</Button></div>
          </div>
        ) : terms === null ? (
          <p className="um-muted" role="status">{t("common.loading")}</p>
        ) : history.length === 0 ? (
          <EmptyState title={t("gpa.history")} description={t("gpa.historyEmpty")} />
        ) : (
          <>
            <div role="img" aria-label={t("gpa.trend")} style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 96, overflowX: "auto" }}>
              {history.map((h) => (
                <div key={h.id} style={{ flex: "1 0 28px", maxWidth: 64, height: `${Math.max(4, ((h.gpa ?? 0) / top) * 100)}%`, background: "var(--accent, currentColor)", borderRadius: 4 }} title={`${h.label}: ${fmt(h.gpa)}`} />
              ))}
            </div>
            {[...history].reverse().map((h) => (
              <div key={h.id} className="list-item">
                <div className="list-item__main">
                  <span className="list-item__title">{h.label}</span>
                  <span className="list-item__meta">
                    {t("gpa.termRow", { gpa: fmt(h.gpa), credits: number(h.totalCredits) })}. {t("gpa.cumulative", { gpa: fmt(h.cumulative) })}
                  </span>
                </div>
                <Button variant="ghost" size="sm" onClick={() => remove(h.id)}>{t("gpa.deleteTerm")}</Button>
              </div>
            ))}
          </>
        )}
      </div>
    </Card>
  );
}
