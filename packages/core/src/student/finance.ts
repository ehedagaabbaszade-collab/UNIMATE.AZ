import type { SupabaseClient } from "@supabase/supabase-js";
import { AZ_DEFAULT_RULES, type GradingRules } from "./semester";
import type { BudgetEntry } from "./budget";

/** Server-backed "My courses", budget and GPA history (tables from migration 20260101006100). Shared by web and mobile. */

export interface StudentCourse {
  id: string;
  name: string;
  totalHours: number;
  missedHours: number;
  semesterScore: number | null;
}
export interface CoursesData {
  courses: StudentCourse[];
  rules: GradingRules;
}
export interface BudgetData {
  entries: BudgetEntry[];
  /** qepik (1 AZN = 100) */
  monthlyLimit: number | null;
}
export interface GpaTerm {
  id: string;
  label: string;
  scaleId: string;
  gpa: number | null;
  totalCredits: number;
  createdAt: string;
  courses: Array<{ name?: string; credits: number; score?: number; letter?: string }>;
}
export interface GpaTermPoint extends GpaTerm {
  /** Credit-weighted GPA of this term and every earlier one; null until a term with credits and a GPA exists. */
  cumulative: number | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);
/** v4 UUID; ids are not secrets (RLS protects rows), so Math.random is an acceptable fallback where crypto.randomUUID is missing (Hermes). */
export function newUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === "x" ? r : (r & 3) | 8).toString(16);
  });
}

/** Stable UUID for (user, local id): two devices importing the same local row upsert the same server row. Not a secret; a simple 128-bit mix. */
export function deterministicUuid(userId: string, localId: string): string {
  const str = `${userId}:${localId}`;
  const h = [0x811c9dc5, 0x1b873593, 0xcc9e2d51, 0x85ebca6b];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    for (let k = 0; k < 4; k++) {
      h[k] = Math.imul(h[k]! ^ (c + k), 0x01000193 + 2 * k) >>> 0;
      h[k] = (h[k]! ^ (h[(k + 1) % 4]! >>> 13)) >>> 0;
    }
  }
  const hex = h.map((x) => x.toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${"89ab"[parseInt(hex[16]!, 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Term history in time order with a running cumulative GPA (credit-weighted across terms). */
export function gpaHistory(terms: readonly GpaTerm[]): GpaTermPoint[] {
  let credits = 0;
  let points = 0;
  return [...terms]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((t) => {
      if (t.gpa !== null && t.totalCredits > 0) {
        credits += t.totalCredits;
        points += t.gpa * t.totalCredits;
      }
      return { ...t, cumulative: credits > 0 ? Math.round((points / credits) * 1000) / 1000 : null };
    });
}

export function diffById<T extends { id: string }>(prev: readonly T[], next: readonly T[]): { upsert: T[]; remove: string[] } {
  const before = new Map(prev.map((x) => [x.id, JSON.stringify(x)]));
  const ids = new Set(next.map((x) => x.id));
  return {
    upsert: next.filter((x) => before.get(x.id) !== JSON.stringify(x)),
    remove: prev.filter((x) => !ids.has(x.id)).map((x) => x.id),
  };
}

/**
 * One-time upgrade import. `readLocal` returns null when there is no local data or it was already handled.
 * The local copy is only marked migrated after the server accepted it (or already had data); a failed upload throws and
 * leaves local untouched so the next load retries.
 */
export async function importLocalOnce<T>(o: {
  readLocal: () => Promise<T | null>;
  fetchServer: () => Promise<T>;
  isEmpty: (v: T) => boolean;
  upload: (local: T) => Promise<T>;
  /** Runs when the server already has rows but a local copy exists (e.g. settings a half-finished earlier import never stored). */
  reconcile?: (server: T, local: T) => Promise<T>;
  markMigrated: () => Promise<void>;
}): Promise<T> {
  const server = await o.fetchServer();
  const local = await o.readLocal();
  if (local === null) return server;
  if (!o.isEmpty(server)) {
    const merged = o.reconcile ? await o.reconcile(server, local) : server;
    await o.markMigrated(); // server wins; the device copy is not uploaded again later
    return merged;
  }
  const stored = await o.upload(local);
  await o.markMigrated();
  return stored;
}

type Res = { error: { message: string } | null };
const ok = (r: Res) => {
  if (r.error) throw new Error(r.error.message);
};
const rows = async <R>(q: PromiseLike<{ data: R[] | null; error: { message: string } | null }>): Promise<R[]> => {
  const r = await q;
  if (r.error) throw new Error(r.error.message);
  return r.data ?? [];
};

// ---------------------------------------------------------------- courses
export const isCoursesEmpty = (d: CoursesData) => d.courses.length === 0;
const saveRules = async (sb: SupabaseClient, userId: string, rules: GradingRules) =>
  ok(await sb.from("academic_finance_settings").upsert({ user_id: userId, course_rules: rules, updated_at: new Date().toISOString() }));
const loadCoursesRaw = async (sb: SupabaseClient): Promise<{ data: CoursesData; hasRules: boolean }> => {
  const [cs, st] = await Promise.all([
    rows<{ id: string; name: string; total_hours: number; missed_hours: number; semester_score: number | string | null }>(
      sb.from("student_courses").select("id,name,total_hours,missed_hours,semester_score").order("created_at"),
    ),
    rows<{ course_rules: GradingRules | null }>(sb.from("academic_finance_settings").select("course_rules")),
  ]);
  const rules = st[0]?.course_rules ?? null;
  return {
    data: {
      courses: cs.map((c) => ({ id: c.id, name: c.name, totalHours: c.total_hours, missedHours: c.missed_hours, semesterScore: c.semester_score === null ? null : Number(c.semester_score) })),
      rules: rules ?? AZ_DEFAULT_RULES,
    },
    hasRules: rules !== null,
  };
};
export const loadCourses = async (sb: SupabaseClient): Promise<CoursesData> => (await loadCoursesRaw(sb)).data;
export async function saveCourses(sb: SupabaseClient, userId: string, prev: CoursesData, next: CoursesData): Promise<void> {
  const d = diffById(prev.courses, next.courses);
  if (d.upsert.length)
    ok(await sb.from("student_courses").upsert(d.upsert.map((c) => ({ id: c.id, user_id: userId, name: c.name, total_hours: c.totalHours, missed_hours: c.missedHours, semester_score: c.semesterScore }))));
  if (d.remove.length) ok(await sb.from("student_courses").delete().in("id", d.remove));
  if (JSON.stringify(prev.rules) !== JSON.stringify(next.rules))
    await saveRules(sb, userId, next.rules);
}

const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Drops or clamps device-local rows the SQL checks would reject, so one bad row can never make the import fail forever. */
export function sanitizeLocalCourses(local: CoursesData): CoursesData {
  const courses = local.courses
    .map((c) => ({ ...c, name: c.name.trim().slice(0, 120) }))
    .filter((c) => c.name.length > 0 && Number.isInteger(c.totalHours) && c.totalHours >= 1 && c.totalHours <= 600 && Number.isInteger(c.missedHours) && c.missedHours >= 0)
    .map((c) => ({ ...c, missedHours: Math.min(c.missedHours, c.totalHours), semesterScore: c.semesterScore !== null && c.semesterScore >= 0 && c.semesterScore <= 100 ? round2(c.semesterScore) : null }))
    .slice(0, 40);
  return { ...local, courses };
}
export function sanitizeLocalBudget(local: BudgetData): BudgetData {
  const entries = local.entries
    .filter((e) => Number.isInteger(e.amount) && e.amount > 0 && e.amount <= 1_000_000_000 && validDate(e.date) && e.category.length >= 1 && e.category.length <= 30)
    .map((e) => (e.note && e.note.length > 80 ? { ...e, note: e.note.slice(0, 80) } : e))
    .slice(-5000);
  const l = local.monthlyLimit;
  return { entries, monthlyLimit: l !== null && Number.isInteger(l) && l > 0 && l <= 1_000_000_000 ? l : null };
}

/** Device-local rows get deterministic server ids (old local ids are not UUIDs) and are uploaded together with the rules. */
export async function uploadLocalCourses(sb: SupabaseClient, userId: string, local: CoursesData): Promise<CoursesData> {
  const clean = sanitizeLocalCourses(local);
  const data = { ...clean, courses: clean.courses.map((c) => ({ ...c, id: isUuid(c.id) ? c.id : deterministicUuid(userId, c.id) })) };
  await saveCourses(sb, userId, { courses: [], rules: AZ_DEFAULT_RULES }, data);
  await saveRules(sb, userId, data.rules); // explicit: also stores rules equal to the defaults, so the server settings row exists
  return data;
}
/** Server load plus one-time device-local import. A local copy's rules are uploaded on any load where the server has none yet. */
export function loadCoursesWithImport(sb: SupabaseClient, userId: string, io: { readLocal: () => Promise<CoursesData | null>; markMigrated: () => Promise<void> }): Promise<CoursesData> {
  let hasRules = true;
  return importLocalOnce({
    ...io,
    fetchServer: async () => {
      const r = await loadCoursesRaw(sb);
      hasRules = r.hasRules;
      return r.data;
    },
    isEmpty: isCoursesEmpty,
    upload: (l) => uploadLocalCourses(sb, userId, l),
    reconcile: async (server, local) => {
      if (hasRules) return server;
      await saveRules(sb, userId, local.rules);
      return { ...server, rules: local.rules };
    },
  });
}

// ---------------------------------------------------------------- budget
export const isBudgetEmpty = (d: BudgetData) => d.entries.length === 0 && d.monthlyLimit === null;
const PAGE = 1000; // PostgREST returns at most 1000 rows per request, so page through (newest first, id as tiebreak)
type TxRow = { id: string; type: "income" | "expense"; amount: number | string; category: string; occurred_on: string; note: string | null };
export async function loadBudget(sb: SupabaseClient): Promise<BudgetData> {
  const tx: TxRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = await rows<TxRow>(
      sb.from("budget_transactions").select("id,type,amount,category,occurred_on,note").eq("currency", "AZN").order("occurred_on", { ascending: false }).order("id").range(from, from + PAGE - 1),
    );
    tx.push(...page);
    if (page.length < PAGE) break; // the SQL cap (5000 rows) bounds the loop
  }
  const st = await rows<{ monthly_limit: number | string | null }>(sb.from("academic_finance_settings").select("monthly_limit"));
  const limit = st[0]?.monthly_limit;
  return {
    entries: tx.map((r) => ({ id: r.id, kind: r.type, amount: Math.round(Number(r.amount) * 100), category: r.category, date: r.occurred_on, ...(r.note ? { note: r.note } : {}) }) as BudgetEntry),
    monthlyLimit: limit == null ? null : Math.round(Number(limit) * 100),
  };
}
export async function saveBudget(sb: SupabaseClient, userId: string, prev: BudgetData, next: BudgetData): Promise<void> {
  const d = diffById(prev.entries, next.entries);
  if (d.upsert.length)
    ok(await sb.from("budget_transactions").upsert(d.upsert.map((e) => ({ id: e.id, user_id: userId, type: e.kind, amount: e.amount / 100, currency: "AZN", category: e.category, occurred_on: e.date, note: e.note ?? null }))));
  if (d.remove.length) ok(await sb.from("budget_transactions").delete().in("id", d.remove));
  if (prev.monthlyLimit !== next.monthlyLimit)
    ok(await sb.from("academic_finance_settings").upsert({ user_id: userId, monthly_limit: next.monthlyLimit === null ? null : next.monthlyLimit / 100, updated_at: new Date().toISOString() }));
}
export async function uploadLocalBudget(sb: SupabaseClient, userId: string, local: BudgetData): Promise<BudgetData> {
  const clean = sanitizeLocalBudget(local);
  const data = { ...clean, entries: clean.entries.map((e) => ({ ...e, id: isUuid(e.id) ? e.id : deterministicUuid(userId, e.id) })) as BudgetEntry[] };
  await saveBudget(sb, userId, { entries: [], monthlyLimit: null }, data);
  return data;
}
/** Server load plus one-time device-local import. A local monthly limit is uploaded on any load where the server has none. */
export const loadBudgetWithImport = (sb: SupabaseClient, userId: string, io: { readLocal: () => Promise<BudgetData | null>; markMigrated: () => Promise<void> }): Promise<BudgetData> =>
  importLocalOnce({
    ...io,
    fetchServer: () => loadBudget(sb),
    isEmpty: isBudgetEmpty,
    upload: (l) => uploadLocalBudget(sb, userId, l),
    reconcile: async (server, local) => {
      const limit = sanitizeLocalBudget(local).monthlyLimit;
      if (server.monthlyLimit !== null || limit === null) return server;
      await saveBudget(sb, userId, server, { ...server, monthlyLimit: limit });
      return { ...server, monthlyLimit: limit };
    },
  });

// ---------------------------------------------------------------- GPA history
export async function listGpaTerms(sb: SupabaseClient): Promise<GpaTerm[]> {
  const r = await rows<{ id: string; term_label: string; scale_id: string; gpa: number | string | null; total_credits: number | string; created_at: string; courses: GpaTerm["courses"] }>(
    sb.from("gpa_terms").select("id,term_label,scale_id,gpa,total_credits,created_at,courses").order("created_at").limit(60),
  );
  return r.map((t) => ({ id: t.id, label: t.term_label, scaleId: t.scale_id, gpa: t.gpa === null ? null : Number(t.gpa), totalCredits: Number(t.total_credits), createdAt: t.created_at, courses: t.courses }));
}
/** Saving the same term label again replaces that term's snapshot. */
export async function saveGpaTerm(sb: SupabaseClient, userId: string, t: { label: string; scaleId: string; gpa: number | null; totalCredits: number; courses: GpaTerm["courses"] }): Promise<void> {
  ok(await sb.from("gpa_terms").upsert({ user_id: userId, term_label: t.label.trim(), scale_id: t.scaleId, gpa: t.gpa, total_credits: t.totalCredits, courses: t.courses }, { onConflict: "user_id,term_label" }));
}
export async function deleteGpaTerm(sb: SupabaseClient, id: string): Promise<void> {
  ok(await sb.from("gpa_terms").delete().eq("id", id));
}

/** Calculator rows (text inputs) to the stored course shape. Call only for rows that already passed validation. */
export function gpaRowsSnapshot(letterMode: boolean, rows: ReadonlyArray<{ name: string; credits: string; score: string; letter: string }>): GpaTerm["courses"] {
  const n = (s: string) => Number(s.trim().replace(",", "."));
  return rows
    .filter((r) => r.credits.trim() !== "" && (letterMode ? r.letter !== "" : r.score.trim() !== ""))
    .slice(0, 40)
    .map((r) => ({ ...(r.name.trim() ? { name: r.name.trim().slice(0, 120) } : {}), credits: n(r.credits), ...(letterMode ? { letter: r.letter } : { score: n(r.score) }) }));
}
