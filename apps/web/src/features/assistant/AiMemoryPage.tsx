"use client";

import { MEMORY_CATEGORIES, type MemoryCategory } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { Button, Card, Dialog, EmptyState, ErrorState, Select, Skeleton, Textarea, useToast } from "@unimate/ui";
import { useState } from "react";
import { useUser } from "@/components/user";
import { groupMemories, memoryListSchema, type MemoryRow } from "@/lib/assistant";
import { getBrowserClient } from "@/lib/supabase/browser";
import { unwrap, useAsync } from "@/lib/use-async";

type Dlg = { kind: "edit"; row: MemoryRow } | { kind: "add" } | { kind: "clear"; category: MemoryCategory | null } | null;

/** Profile > AI memory: opt-in switch, notes grouped by category, add / edit / delete / clear. */
export function AiMemoryPage() {
  const { t } = useI18n();
  const user = useUser();
  const { toast } = useToast();
  const data = useAsync(async () => {
    const sb = getBrowserClient();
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
  const sb = () => getBrowserClient();
  const open = (d: Dlg) => {
    setText(d?.kind === "edit" ? d.row.content : "");
    setCat("other");
    setDlg(d);
  };
  const toggle = (on: boolean) => void run(() => sb().rpc("ai_memory_set_enabled", { p_enabled: on, p_platform: "web" }), t(on ? "assistant.memory.turnedOn" : "assistant.memory.turnedOff"));
  const submit = () => {
    if (dlg?.kind === "edit") void run(() => sb().rpc("ai_memory_update", { p_id: dlg.row.id, p_content: text }), t("assistant.memory.saved"));
    else if (dlg?.kind === "add") void run(() => sb().rpc("ai_memory_add", { p_category: cat, p_content: text }), t("assistant.memory.saved"));
    else if (dlg?.kind === "clear") void run(() => sb().rpc("ai_memory_clear", { p_category: dlg.category }), t("assistant.memory.deleted"));
  };

  const d = data.data;
  const groups = d ? groupMemories(d.rows) : [];
  const clear = dlg?.kind === "clear";
  return (
    <div className="stack">
      <h1>{t("assistant.memory.title")}</h1>
      <Card>
        <div className="stack">
          <strong>{t("assistant.memory.heading")}</strong>
          <p>{t("assistant.memory.intro")}</p>
          <label style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <input type="checkbox" role="switch" checked={d?.enabled ?? false} disabled={!d || busy} onChange={(e) => toggle(e.target.checked)} />
            <span>{t("assistant.memory.toggle")}</span>
          </label>
        </div>
      </Card>
      {data.loading && !d ? <Skeleton height={80} /> : null}
      {data.error && !d ? <ErrorState title={t("common.genericError")} action={<Button onClick={data.reload}>{t("common.retry")}</Button>} /> : null}
      {d && !d.enabled && d.rows.length > 0 ? (
        <p className="warn-box" role="status">
          {t("assistant.memory.offNote")}
        </p>
      ) : null}
      {d && d.rows.length === 0 ? <EmptyState title={t("assistant.memory.empty")} /> : null}
      {groups.map((g) => (
        <Card key={g.category}>
          <div className="stack">
            <strong>{t(`assistant.memory.categories.${g.category}`)}</strong>
            {g.items.map((r) => (
              <div key={r.id} className="stack">
                <p style={{ overflowWrap: "anywhere" }}>{r.content}</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <Button size="sm" variant="secondary" onClick={() => open({ kind: "edit", row: r })}>
                    {t("assistant.memory.edit")}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void run(() => sb().rpc("ai_memory_delete", { p_id: r.id }), t("assistant.memory.deleted"))}>
                    {t("assistant.memory.delete")}
                  </Button>
                </div>
              </div>
            ))}
            <Button size="sm" variant="danger" onClick={() => open({ kind: "clear", category: g.category })}>
              {t("assistant.memory.clearCategory")}
            </Button>
          </div>
        </Card>
      ))}
      {d?.enabled ? (
        <Button variant="secondary" onClick={() => open({ kind: "add" })}>
          {t("assistant.memory.add")}
        </Button>
      ) : null}
      {d && d.rows.length > 0 ? (
        <Button variant="danger" onClick={() => open({ kind: "clear", category: null })}>
          {t("assistant.memory.clearAll")}
        </Button>
      ) : null}
      <Dialog
        open={dlg !== null}
        onClose={() => setDlg(null)}
        title={clear ? t("assistant.memory.confirmTitle") : dlg?.kind === "edit" ? t("assistant.memory.edit") : t("assistant.memory.add")}
        actions={
          <>
            <Button variant="secondary" onClick={() => setDlg(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant={clear ? "danger" : "primary"} loading={busy} disabled={!clear && !text.trim()} onClick={submit}>
              {clear ? t("assistant.memory.delete") : t("common.save")}
            </Button>
          </>
        }
      >
        {clear ? (
          <p>{t("assistant.memory.confirmBody")}</p>
        ) : (
          <div className="stack">
            {dlg?.kind === "add" ? (
              <Select label={t("assistant.memory.category")} value={cat} onChange={(e) => setCat(e.target.value as MemoryCategory)}>
                {MEMORY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`assistant.memory.categories.${c}`)}
                  </option>
                ))}
              </Select>
            ) : null}
            <Textarea label={t("assistant.memory.addPlaceholder")} value={text} maxLength={500} rows={3} onChange={(e) => setText(e.target.value)} />
          </div>
        )}
      </Dialog>
    </div>
  );
}
