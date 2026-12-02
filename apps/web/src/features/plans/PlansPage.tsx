"use client";

import { useI18n } from "@unimate/i18n/react";
import { UsageMeter } from "@/features/documents/UsageMeter";

/** Paid plans are not available yet: shows the current plan and real usage limits only. No prices, no checkout. */
export function PlansPage() {
  const { t } = useI18n();
  return (
    <div className="stack-lg">
      <div className="page-head">
        <h1>{t("mobile.profile.plans.title")}</h1>
      </div>
      <h2>{t("mobile.checkout.soonTitle")}</h2>
      <p className="um-hint">{t("mobile.checkout.soonBody")}</p>
      <UsageMeter />
    </div>
  );
}
