"use client";

import { Badge, Button, EmptyState, ErrorState, Skeleton, Tabs } from "@unimate/ui";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@unimate/i18n/react";
import type { DocumentRow } from "@/lib/db";
import { useUser } from "@/components/user";
import { readLocal } from "@/lib/local-files";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useVisibleInterval } from "@/lib/use-visible-interval";
import { unwrap, useAsync } from "@/lib/use-async";
import { CardsView } from "../flashcards/CardsView";
import { ChatPanel } from "./ChatPanel";
import { DOC_COLUMNS, STATUS_TONE, isInFlight } from "./DocumentsList";
import { QuizPanel } from "./QuizPanel";
import { SummaryPanel } from "./SummaryPanel";

/** Opens the original from this browser's device storage (object URL); says so when it lives on another device. */
function OriginalFile({ d }: { d: DocumentRow }) {
  const { t } = useI18n();
  const uid = useUser().id;
  const [present, setPresent] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    readLocal(uid, d.id).then((f) => alive && setPresent(f !== null), () => alive && setPresent(false));
    return () => {
      alive = false;
    };
  }, [uid, d.id]);
  if (present === null) return null;
  if (!present) return <p className="um-muted">{t("documents.originalOnOtherDevice")}</p>;
  const open = async () => {
    const f = await readLocal(uid, d.id);
    if (!f) return setPresent(false);
    const url = URL.createObjectURL(new Blob([f], { type: d.mime_type }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  return (
    <div className="row">
      <Button variant="secondary" size="sm" onClick={() => void open()}>
        {t("documents.openOriginal")}
      </Button>
    </div>
  );
}

export function DocumentWorkspace({ documentId }: { documentId: string }) {
  const { t } = useI18n();
  const doc = useAsync<DocumentRow | null>(async () => {
    const res = await getBrowserClient().from("documents").select(DOC_COLUMNS).eq("id", documentId).maybeSingle<DocumentRow>();
    return unwrap(res);
  }, [documentId]);

  const inFlight = doc.data ? isInFlight(doc.data.status) : false;
  const reload = doc.reload;
  useVisibleInterval(reload, 4000, inFlight);

  if (doc.loading && doc.data === undefined) return <Skeleton height={240} />;
  if (doc.error) return <ErrorState title={t("documents.loadFailed")} description={doc.error} action={<Button onClick={doc.reload}>{t("common.retry")}</Button>} />;
  const d = doc.data;
  if (!d) return <EmptyState title={t("ai.notFound")} action={<Link className="um-btn" href="/documents">{t("common.back")}</Link>} />;

  return (
    <div className="stack-lg">
      <div className="page-head">
        <Link href="/documents" style={{ fontSize: "var(--text-sm)" }}>← {t("documents.title")}</Link>
        <h1 style={{ overflowWrap: "anywhere" }}>{d.title}</h1>
        <div className="row">
          <Badge tone={STATUS_TONE[d.status]}>{t(`documents.status.${d.status}`)}</Badge>
          {d.page_count != null ? <span className="um-muted">{t("documents.pages", { n: d.page_count })}</span> : null}
        </div>
      </div>

      <OriginalFile d={d} />

      {d.status === "failed" ? (
        <ErrorState title={t("documents.failedTitle")} description={d.error && /no extractable text/.test(d.error) ? `${d.error}. ${t("documents.noTextHint")}` : (d.error ?? undefined)} />
      ) : d.status !== "ready" ? (
        <EmptyState title={t("documents.notReadyTitle")} description={`${t("documents.notReadyBody")} ${t("documents.refreshing")}`} />
      ) : (
        <Tabs
          label={t("documents.tabs.label")}
          items={[
            { id: "summary", label: t("documents.tabs.summary"), content: <SummaryPanel documentId={d.id} /> },
            { id: "chat", label: t("documents.tabs.chat"), content: <ChatPanel documentId={d.id} mime={d.mime_type} /> },
            { id: "quiz", label: t("documents.tabs.quiz"), content: <QuizPanel documentId={d.id} /> },
            { id: "cards", label: t("documents.tabs.cards"), content: <CardsView documentId={d.id} /> },
          ]}
        />
      )}
    </div>
  );
}
