import { formatBytes } from "@unimate/i18n";
import { useI18n } from "@unimate/i18n/react";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { AppText, Button, Card, ErrorState, ListGroup, ListRow, Skeleton, useToast } from "../../components/ui";
import { useUser } from "../../state/session";
import { localUsage, removeLocal, type LocalUsage } from "../../lib/local-files";

/** Space used by UNIMATE originals on this device, free disk space, and per-file delete. `titles` maps document id -> title. */
export function DeviceStorage({ titles, version, onChanged }: { titles: Record<string, string>; version: number; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const uid = useUser().user.id;
  const [usage, setUsage] = useState<LocalUsage | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    try {
      setUsage(localUsage(uid));
      setError(false);
    } catch {
      setError(true);
    }
  }, [uid]);
  useEffect(load, [load, version]);

  if (error) return <ErrorState title={t("documents.storageLoadFailed")} action={<Button title={t("common.retry")} onPress={load} />} />;
  if (!usage) return <Skeleton height={90} />;
  return (
    <View style={{ gap: 12 }}>
      <Card>
        <AppText variant="label">{t("documents.storageTitle")}</AppText>
        <AppText variant="caption" muted>
          {t("documents.storageUsed")}: {formatBytes(locale, usage.bytes)} · {t("documents.storageFiles")}: {usage.files}
        </AppText>
        <AppText variant="caption" muted>
          {usage.freeBytes == null ? t("documents.storageFreeUnknown") : `${t("documents.storageFree")}: ${formatBytes(locale, usage.freeBytes)}`}
        </AppText>
      </Card>
      {usage.ids.length === 0 ? (
        <AppText variant="caption" muted>
          {t("documents.storageEmpty")}
        </AppText>
      ) : (
        <ListGroup title={t("documents.storageTitle")}>
          {usage.ids.map((id) => (
            <ListRow
              key={id}
              icon="materials"
              title={titles[id] ?? id.slice(0, 8)}
              trailing={
                <Button
                  small
                  variant="ghost"
                  title={t("documents.storageRemove")}
                  onPress={() => {
                    removeLocal(uid, id);
                    toast(t("documents.storageRemoved"), "success");
                    onChanged();
                  }}
                />
              }
            />
          ))}
        </ListGroup>
      )}
    </View>
  );
}
