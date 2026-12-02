import { formatBytes } from "@unimate/i18n";
import { useI18n } from "@unimate/i18n/react";
import { useRouter } from "expo-router";
import { Fragment, useEffect, useState } from "react";
import { Alert, View } from "react-native";
import type { IconName } from "@unimate/ui/icons";
import { AppText, Button, EmptyState, ErrorState, ListGroup, ListRow, Notice, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import type { DocumentRow } from "../../lib/db";
import { DOC_COLUMNS, POLL_MS, STATUS_TONE, anyInFlight } from "../../lib/documents";
import { edgeErrorMessageKey } from "../../lib/edge";
import { removeLocal } from "../../lib/local-files";
import { unwrap, useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { DeviceStorage } from "./DeviceStorage";
import { resendFromLocal } from "./upload-flow";
import { UsageMeter } from "./UsageMeter";

const FILE_ICON: Record<string, IconName> = {
  "application/pdf": "file-pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "file-docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "file-pptx",
  "image/png": "file-image",
  "image/jpeg": "file-image",
};

/** All documents with status, long-press delete and the monthly usage meter (upload lives in the AI Study composer). */
export function DocumentsList() {
  const { t, date, locale } = useI18n();
  const router = useRouter();
  const { theme } = useTheme();
  const { user, supabase: sb } = useUser();
  const { toast } = useToast();
  const docs = useAsync<DocumentRow[]>(async () => unwrap(await sb.from("documents").select(DOC_COLUMNS).order("created_at", { ascending: false })), []);

  // Live status: poll while anything is still being processed (Realtime is not enabled for these tables).
  const inFlight = anyInFlight(docs.data);
  const reload = docs.reload;
  useEffect(() => {
    if (!inFlight) return;
    const id = setInterval(reload, POLL_MS);
    return () => clearInterval(id);
  }, [inFlight, reload]);

  const [storageVersion, setStorageVersion] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryErr, setRetryErr] = useState<Record<string, string>>({});
  /** Restarts processing for a document stuck in "uploaded"/"failed"; the server's reason stays on screen. */
  async function retry(d: DocumentRow) {
    setBusyId(d.id);
    setRetryErr((m) => ({ ...m, [d.id]: "" }));
    const r = await resendFromLocal(sb, user.id, d).catch((e): Awaited<ReturnType<typeof resendFromLocal>> => ({ kind: "failed", message: e instanceof Error ? e.message : "" }));
    setBusyId(null);
    const fail = (msg: string) => setRetryErr((m) => ({ ...m, [d.id]: msg }));
    if (r.kind === "no_local") fail(t("documents.retryNoLocal"));
    else if (r.kind === "failed") fail(r.message || t("common.genericError"));
    else if (r.processError) fail(t(edgeErrorMessageKey(r.processError), { message: r.processError.message ?? "" }));
    else toast(t("documents.uploaded"), "success");
    docs.reload();
  }

  function confirmRemove(d: DocumentRow) {
    Alert.alert(t("documents.deleteConfirm"), d.title, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"),
        style: "destructive",
        onPress: async () => {
          // storage object first, then the device copy (best effort), then the row
          await sb.storage.from("documents").remove([d.storage_path]);
          try {
            removeLocal(user.id, d.id);
          } catch {
            /* a missing/locked device copy must not block deleting the row */
          }
          const del = await sb.from("documents").delete().eq("id", d.id);
          if (del.error) return toast(del.error.message, "error");
          toast(t("documents.deleted"), "success");
          setStorageVersion((v) => v + 1);
          docs.reload();
        },
      },
    ]);
  }

  return (
    <Screen>
      <ScreenHeader title={t("mobile.aiStudy.myDocs")} />
      <UsageMeter />
      <DeviceStorage titles={Object.fromEntries((docs.data ?? []).map((d) => [d.id, d.title]))} version={storageVersion} onChanged={() => setStorageVersion((v) => v + 1)} />
      {docs.loading && !docs.data ? (
        <View style={{ gap: 12 }}>
          <Skeleton height={110} />
          <Skeleton height={110} />
        </View>
      ) : docs.error ? (
        <ErrorState title={t("documents.loadFailed")} description={docs.error} action={<Button title={t("common.retry")} onPress={docs.reload} />} />
      ) : docs.data && docs.data.length === 0 ? (
        <EmptyState title={t("documents.empty")} description={t("documents.emptyBody")} />
      ) : (
        <ListGroup title={t("documents.title")} footer={inFlight ? t("documents.refreshing") : t("documents.longPressHint")}>
          {(docs.data ?? []).map((d) => {
            const meta = [date(d.created_at), d.page_count != null ? t("documents.pages", { n: d.page_count }) : null, d.size_bytes != null ? formatBytes(locale, d.size_bytes) : null].filter(Boolean).join(" · ");
            const status = d.status === "ready" ? null : t(`documents.status.${d.status}`);
            const statusColor = STATUS_TONE[d.status] === "danger" ? theme.danger : STATUS_TONE[d.status] === "warning" ? theme.warning : theme.active;
            return (
              <Fragment key={d.id}>
              <ListRow
                icon={FILE_ICON[d.mime_type] ?? "materials"}
                iconColor={d.status === "failed" ? theme.danger : undefined}
                title={d.title}
                subtitle={d.status === "failed" && d.error ? d.error : meta}
                subtitleColor={d.status === "failed" ? theme.danger : undefined}
                trailing={status ? <AppText variant="caption" style={{ color: statusColor, fontWeight: "600" }}>{status}</AppText> : undefined}
                onPress={() => router.push({ pathname: "/documents/[id]", params: { id: d.id } })}
                onLongPress={() => confirmRemove(d)}
                longPressLabel={t("common.delete")}
              />
              {retryErr[d.id] ? <Notice text={retryErr[d.id]!} /> : null}
              {d.status === "failed" ? <Button small title={t("documents.retryProcess")} loading={busyId === d.id} onPress={() => void retry(d)} /> : null}
              </Fragment>
            );
          })}
        </ListGroup>
      )}
    </Screen>
  );
}
