import { useI18n } from "@unimate/i18n/react";
import { View } from "react-native";
import { Button, Notice } from "./ui";

export function LoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <View style={{ gap: 12 }}>
      <Notice text={t("common.syncLoadError")} />
      <Button title={t("common.retry")} variant="secondary" onPress={onRetry} />
    </View>
  );
}
