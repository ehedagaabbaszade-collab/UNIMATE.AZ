import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { deterministicUuid, isUuid, loadBudget, loadBudgetWithImport, loadCoursesWithImport, sanitizeLocalBudget, sanitizeLocalCourses } from "./finance";
import { AZ_DEFAULT_RULES } from "./semester";

type Call = { t: string; v: any };
function fakeSb(tables: Record<string, unknown[]>, calls: Call[] = []) {
  return {
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      let r: [number, number] | null = null;
      Object.assign(q, {
        select: () => q,
        eq: () => q,
        order: () => q,
        range: (a: number, b: number) => {
          r = [a, b];
          return q;
        },
        upsert: (v: unknown) => {
          calls.push({ t, v });
          return Promise.resolve({ error: null });
        },
        then: (res: (x: unknown) => unknown) => Promise.resolve({ data: r ? (tables[t] ?? []).slice(r[0], r[1] + 1) : (tables[t] ?? []), error: null }).then(res),
      });
      return q;
    },
  } as unknown as SupabaseClient;
}
const U = "00000000-0000-4000-8000-000000000001";
const course = { id: "c1", name: "A", total_hours: 10, missed_hours: 0, semester_score: null };
const tx = { id: "t1", type: "expense", amount: 1, category: "food", occurred_on: "2026-11-01", note: null };

describe("deterministicUuid", () => {
  it("is stable per (user, local id) and differs otherwise", () => {
    expect(deterministicUuid(U, "abc")).toBe(deterministicUuid(U, "abc"));
    expect(deterministicUuid(U, "abc")).not.toBe(deterministicUuid(U, "abd"));
    expect(deterministicUuid(U, "abc")).not.toBe(deterministicUuid("00000000-0000-4000-8000-000000000002", "abc"));
    expect(isUuid(deterministicUuid(U, "abc"))).toBe(true);
  });
  it("two devices uploading the same local rows send identical ids", async () => {
    const run = async () => {
      const calls: Call[] = [];
      const local = { entries: [{ id: "l1", kind: "expense" as const, amount: 500, category: "food" as const, date: "2026-11-01" }], monthlyLimit: null };
      await loadBudgetWithImport(fakeSb({}, calls), U, { readLocal: async () => local, markMigrated: async () => {} });
      return JSON.stringify(calls);
    };
    expect(await run()).toBe(await run());
  });
});

describe("loadBudget paging", () => {
  it("reads past the 1000-row API page size", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ ...tx, id: `i${i}` }));
    expect((await loadBudget(fakeSb({ budget_transactions: rows }))).entries).toHaveLength(2500);
  });
});

describe("settings upload independent of rows", () => {
  const local = { courses: [], rules: { ...AZ_DEFAULT_RULES, absenceLimitPct: 30 } };
  it("uploads local rules when the server has courses but no settings", async () => {
    const calls: Call[] = [];
    const sb = fakeSb({ student_courses: [course], academic_finance_settings: [] }, calls);
    const out = await loadCoursesWithImport(sb, U, { readLocal: async () => local, markMigrated: async () => {} });
    expect(out.rules.absenceLimitPct).toBe(30);
    expect(calls.some((c) => c.t === "academic_finance_settings" && c.v.course_rules.absenceLimitPct === 30)).toBe(true);
  });
  it("does not touch settings the server already has", async () => {
    const calls: Call[] = [];
    const sb = fakeSb({ student_courses: [course], academic_finance_settings: [{ course_rules: AZ_DEFAULT_RULES }] }, calls);
    await loadCoursesWithImport(sb, U, { readLocal: async () => local, markMigrated: async () => {} });
    expect(calls).toEqual([]);
  });
  it("uploads a local monthly limit when the server has transactions but no limit", async () => {
    const calls: Call[] = [];
    const sb = fakeSb({ budget_transactions: [tx], academic_finance_settings: [] }, calls);
    const out = await loadBudgetWithImport(sb, U, { readLocal: async () => ({ entries: [], monthlyLimit: 30000 }), markMigrated: async () => {} });
    expect(out.monthlyLimit).toBe(30000);
    expect(calls[0]!.v.monthly_limit).toBe(300);
  });
});

describe("sanitize local data before upload", () => {
  it("drops or clamps rows the SQL checks would reject", () => {
    const b = sanitizeLocalBudget({
      monthlyLimit: 5_000_000_000,
      entries: [
        { id: "a", kind: "expense", amount: 100, category: "food", date: "2026-02-31" },
        { id: "b", kind: "expense", amount: 0, category: "food", date: "2026-02-10" },
        { id: "c", kind: "income", amount: 100, category: "job", date: "2026-02-10", note: "x".repeat(90) },
      ],
    });
    expect(b.monthlyLimit).toBeNull();
    expect(b.entries.map((e) => e.id)).toEqual(["c"]);
    expect(b.entries[0]!.note).toHaveLength(80);
    const c = sanitizeLocalCourses({
      rules: AZ_DEFAULT_RULES,
      courses: [
        { id: "1", name: " ", totalHours: 10, missedHours: 0, semesterScore: null },
        { id: "2", name: "Math", totalHours: 10, missedHours: 12, semesterScore: 150 },
      ],
    });
    expect(c.courses).toEqual([{ id: "2", name: "Math", totalHours: 10, missedHours: 10, semesterScore: null }]);
  });
});
