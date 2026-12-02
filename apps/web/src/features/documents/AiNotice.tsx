"use client";

import { Button, Dialog } from "@unimate/ui";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useUser } from "@/components/user";
import { useI18n } from "@unimate/i18n/react";
import { aiNoticeSeen, markAiNoticeSeen } from "@/lib/ai-notice";

/** `ask()` resolves true at once when already accepted, else shows the design-system Dialog (focus trap, Esc = cancel). Render `dialog` once. */
export function useAiNotice(): { ask: () => Promise<boolean>; dialog: ReactNode } {
  const { t } = useI18n();
  const user = useUser();
  const [open, setOpen] = useState(false);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback(
    () =>
      aiNoticeSeen(user.id)
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            pending.current = resolve;
            setOpen(true);
          }),
    [user.id],
  );
  const done = (ok: boolean) => {
    if (ok) markAiNoticeSeen(user.id);
    setOpen(false);
    pending.current?.(ok);
    pending.current = null;
  };
  const dialog = (
    <Dialog
      open={open}
      title={t("documents.aiNoticeTitle")}
      onClose={() => done(false)}
      actions={
        <>
          <Button variant="ghost" onClick={() => done(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => done(true)}>{t("documents.aiNoticeAccept")}</Button>
        </>
      }
    >
      <p>{t("documents.aiNoticeBody")}</p>
    </Dialog>
  );
  return { ask, dialog };
}
