"use client";

import { useI18n } from "@unimate/i18n/react";
import { Button } from "@unimate/ui";

export function LoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="stack">
      <p className="err-box" role="alert">{t("common.syncLoadError")}</p>
      <div>
        <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>
      </div>
    </div>
  );
}
