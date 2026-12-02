import { useT } from "@unimate/i18n/react";
import { ScreenHeader } from "../../src/components/ui";
import { SettingsScreen } from "../../src/features/settings/SettingsScreen";

/** Settings: a pushed stack route (reached from the Profil tab). */
export default function More() {
  const t = useT();
  return (
    <>
      <ScreenHeader title={t("nav.settings")} />
      <SettingsScreen />
    </>
  );
}
