import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { BackendNotConfigured } from "@/components/BackendNotConfigured";
import { ModeProvider, UserProvider } from "@/components/user";
import { LegalGate } from "@/features/legal/LegalGate";
import { LocaleSync } from "@/i18n/LocaleSync";
import { mfaRoute } from "@unimate/core";
import { onboardingSkipped, requireSession } from "@/lib/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  if (!session) return <BackendNotConfigured />;
  // Defence in depth with proxy.ts: every (app) route needs aal2 when the user has a verified factor (fail closed on error).
  if (mfaRoute((await session.supabase.auth.mfa.getAuthenticatorAssuranceLevel()).data) === "challenge") redirect("/mfa");
  if (!session.profile?.university_id && !(await onboardingSkipped())) redirect("/onboarding");
  const mode = "student" as const; // teacher portal hidden (founder decision 2026-12-02); code and routes kept
  const displayName = session.profile?.display_name ?? null;
  return (
    <UserProvider user={{ id: session.user.id, email: session.user.email ?? null, displayName }}>
      <LocaleSync userId={session.user.id} profileLocale={session.profile?.locale ?? null} localeSetAt={session.profile?.locale_set_at ?? null} />
      <LegalGate />
      <ModeProvider value={mode}>
        <AppShell mode={mode} displayName={displayName ?? session.user.email ?? null}>{children}</AppShell>
      </ModeProvider>
    </UserProvider>
  );
}
