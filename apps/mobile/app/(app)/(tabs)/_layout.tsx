import { useT } from "@unimate/i18n/react";
import { usePathname } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { TabInsetContext, useNativeTabsLook, useTabBarClearance } from "../../../src/components/Glass";
import { FIXED_TABS, MODULES, tabRouteOf } from "../../../src/lib/registry";

/** Native tab symbols per module id (+ home/more): SF Symbols on iOS, Material icons on Android. Unknown ids fall back to a dot. */
const ICONS: Record<string, { sf: string; md: string }> = {
  home: { sf: "house.fill", md: "home" },
  profile: { sf: "person.crop.circle.fill", md: "person" },
  aiStudy: { sf: "sparkles", md: "auto_awesome" },
  notes: { sf: "doc.text.fill", md: "description" },
  campus: { sf: "building.columns.fill", md: "school" },
  career: { sf: "briefcase.fill", md: "work" },
  planner: { sf: "calendar", md: "calendar_month" },
  quiz: { sf: "checklist", md: "quiz" },
  flashcards: { sf: "rectangle.stack.fill", md: "style" },
  courses: { sf: "list.bullet.rectangle.fill", md: "view_timeline" },
  budget: { sf: "creditcard.fill", md: "account_balance_wallet" },
  gamification: { sf: "trophy.fill", md: "emoji_events" },
  focus: { sf: "timer", md: "timer" },
  gpa: { sf: "graduationcap.fill", md: "school" },
  classes: { sf: "person.3.fill", md: "groups" },
};
const icon = (id: string) => {
  const i = ICONS[id] ?? { sf: "circle.fill", md: "circle" };
  return <NativeTabs.Trigger.Icon sf={i.sf as never} md={i.md as never} />;
};

/**
 * Bottom navigation: the system's native tab bar (Liquid Glass on iOS 26, Material 3 on Android).
 * Exactly five tabs: AI Study, Planner, Career, Campus, Profil. Every other tab file stays declared hidden so Expo
 * Router does not auto-add it; those modules open from Home / Settings via their stack pages.
 */
export default function TabsLayout() {
  const t = useT();
  const clearance = useTabBarClearance();
  const fixed = FIXED_TABS.flatMap((id) => MODULES.find((m) => m.id === id) ?? []);
  // AI Study replaces the tab bar with its own Safari-style composer, so the system bar is hidden there.
  const onStudy = usePathname() === "/study";
  const look = useNativeTabsLook();
  // Constant on purpose: changing it on /study re-rendered every mounted tab exactly when the bar hides (the visible hitch).
  // AI Study provides its own inset (app/(app)/(tabs)/study.tsx).
  return (
    <TabInsetContext.Provider value={clearance}>
      <NativeTabs hidden={onStudy} minimizeBehavior="onScrollDown" {...look}>
        {fixed.map((m) => (
          <NativeTabs.Trigger key={m.id} name={tabRouteOf(m)}>
            <NativeTabs.Trigger.Label>{t(m.labelKey)}</NativeTabs.Trigger.Label>
            {icon(m.id)}
          </NativeTabs.Trigger>
        ))}
        <NativeTabs.Trigger name="me">
          <NativeTabs.Trigger.Label>{t("brand.module.profile")}</NativeTabs.Trigger.Label>
          {icon("profile")}
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="index" hidden />
        <NativeTabs.Trigger name="pin-classes" hidden />
        {MODULES.filter((m) => !FIXED_TABS.includes(m.id)).map((m) => (
          <NativeTabs.Trigger key={m.id} name={tabRouteOf(m)} hidden />
        ))}
      </NativeTabs>
    </TabInsetContext.Provider>
  );
}
