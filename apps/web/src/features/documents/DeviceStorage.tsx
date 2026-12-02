"use client";

import { Button, Card, ErrorState, Skeleton, useToast } from "@unimate/ui";
import { formatBytes } from "@unimate/i18n";
import { useI18n } from "@unimate/i18n/react";
import { useCallback, useEffect, useState } from "react";
import { useUser } from "@/components/user";
import { LocalFilesUnsupportedError, localUsage, removeLocal, type LocalUsage } from "@/lib/local-files";

/** Space used by UNIMATE originals in this browser, free space, and per-file delete. `titles` maps document id -> title. */
export function DeviceStorage({ titles, version, onChanged }: { titles: Record<string, string>; version: number; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const uid = useUser().id;
  const [usage, setUsage] = useState<LocalUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    localUsage(uid).then(
      (u) => {
        setUsage(u);
        setError(null);
      },
      (e) => setError(e instanceof LocalFilesUnsupportedError ? t("documents.localUnsupported") : t("documents.storageLoadFailed")),
    );
  }, [t, uid]);
  useEffect(load, [load, version]);

  if (error) return <ErrorState title={t("documents.storageLoadFailed")} description={error} action={<Button onClick={load}>{t("common.retry")}</Button>} />;
  if (!usage) return <Skeleton height={90} />;
  return (
    <Card>
      <h2>{t("documents.storageTitle")}</h2>
      <p className="um-muted">
        {t("documents.storageUsed")}: {formatBytes(locale, usage.bytes)} · {t("documents.storageFiles")}: {usage.files}
      </p>
      <p className="um-muted">{usage.freeBytes == null ? t("documents.storageFreeUnknown") : `${t("documents.storageFree")}: ${formatBytes(locale, usage.freeBytes)}`}</p>
      {usage.ids.length === 0 ? (
        <p className="um-muted">{t("documents.storageEmpty")}</p>
      ) : (
        <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
          {usage.ids.map((id) => (
            <li key={id} className="row row--between" style={{ gap: 8 }}>
              <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{titles[id] ?? id.slice(0, 8)}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  await removeLocal(uid, id);
                  toast(t("documents.storageRemoved"), "success");
                  onChanged();
                }}
              >
                {t("documents.storageRemove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
