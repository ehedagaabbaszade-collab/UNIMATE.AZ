import { useI18n } from "@unimate/i18n/react";
import { AppText, Screen, ScreenHeader } from "../../src/components/ui";
import { UsageMeter } from "../../src/features/documents/UsageMeter";
import { spacing } from "../../src/theme/tokens";

/** Paid plans are not available yet: shows the current plan and real usage limits only. No prices, no checkout. */
export default function PlansRoute() {
  const { t } = useI18n();
  return (
    <Screen style={{ gap: spacing.lg }}>
      <ScreenHeader title={t("mobile.profile.plans.title")} />
      <AppText variant="title" accessibilityRole="header">{t("mobile.checkout.soonTitle")}</AppText>
      <AppText muted>{t("mobile.checkout.soonBody")}</AppText>
      <UsageMeter />
    </Screen>
  );
}
