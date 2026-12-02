import { useCallback, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@unimate/i18n/react";
import { AppText, Button, Dialog } from "../../components/ui";
import { aiNoticeSeen, markAiNoticeSeen } from "../../lib/ai-notice";

/** `ask()` resolves true at once when already accepted, else shows the app Dialog (not a system Alert). Render `dialog` once. */
export function useAiNotice(uid: string): { ask: () => Promise<boolean>; dialog: ReactNode } {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback(async () => {
    if (await aiNoticeSeen(uid)) return true;
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setOpen(true);
    });
  }, [uid]);
  const done = (ok: boolean) => {
    if (ok) void markAiNoticeSeen(uid);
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
          <Button title={t("documents.aiNoticeAccept")} onPress={() => done(true)} />
          <Button title={t("common.cancel")} variant="ghost" onPress={() => done(false)} />
        </>
      }
    >
      <AppText>{t("documents.aiNoticeBody")}</AppText>
    </Dialog>
  );
  return { ask, dialog };
}
