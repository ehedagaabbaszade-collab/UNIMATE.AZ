import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb } from "./harness";

// Migration 20260101006100: student_courses, academic_finance_settings, gpa_terms, budget_transactions (owner-only).

let db: PGlite;
const A = "00000000-0000-4000-8000-00000000fa01";
const B = "00000000-0000-4000-8000-00000000fa02";
const TABLES = ["student_courses", "academic_finance_settings", "gpa_terms", "budget_transactions"];

const as = (uid: string, sql: string, params: unknown[] = []) => asUser(db, uid, (tx) => tx.query<Record<string, any>>(sql, params));
const fails = async (uid: string, sql: string, params: unknown[] = []) => {
  let err: Error | null = null;
  try {
    await as(uid, sql, params);
  } catch (e) {
    err = e as Error;
  }
  expect(err, `expected failure: ${sql}`).not.toBeNull();
};
const tx = (uid: string, amount: unknown = 12.5) =>
  as(uid, "insert into public.budget_transactions (user_id, type, amount, category, occurred_on) values ($1, 'expense', $2, 'food', '2026-11-01') returning id", [uid, amount]);

beforeAll(async () => {
  db = await createTestDb({ seed: false });
  for (const [i, u] of [A, B].entries()) await db.query("insert into auth.users (id, email) values ($1, $2)", [u, `af${i}@example.test`]);
}, 120_000);
afterAll(async () => {
  await db.close();
});

describe("academic + finance tables", () => {
  it("owner can write and read their rows; currency defaults to AZN", async () => {
    await as(A, "insert into public.student_courses (user_id, name, total_hours) values ($1, 'Calculus', 60)", [A]);
    await as(A, "insert into public.gpa_terms (user_id, term_label, scale_id, gpa, total_credits) values ($1, '2026 fall', 'az-100-default', 3.2, 30)", [A]);
    await as(A, "insert into public.academic_finance_settings (user_id, monthly_limit) values ($1, 300)", [A]);
    await tx(A);
    expect((await as(A, "select count(*)::int n from public.student_courses")).rows[0]!.n).toBe(1);
    expect((await as(A, "select currency from public.budget_transactions")).rows[0]!.currency).toBe("AZN");
  });

  it("another user sees, updates and deletes nothing, and cannot insert for someone else", async () => {
    for (const t of TABLES) expect((await as(B, `select 1 from public.${t}`)).rows, t).toEqual([]);
    expect((await as(B, "update public.budget_transactions set amount = 1 returning id")).rows).toEqual([]);
    expect((await as(B, "delete from public.gpa_terms returning id")).rows).toEqual([]);
    await fails(B, "insert into public.student_courses (user_id, name, total_hours) values ($1, 'x', 10)", [A]);
    expect((await as(A, "select count(*)::int n from public.gpa_terms")).rows[0]!.n).toBe(1);
  });

  it("anon is denied on every table", async () => {
    for (const t of TABLES) {
      let err: Error | null = null;
      try {
        await asAnon(db, (t2) => t2.query(`select 1 from public.${t}`));
      } catch (e) {
        err = e as Error;
      }
      expect(err, t).not.toBeNull();
    }
  });

  it("checks reject bad amounts, hours, currency and long notes", async () => {
    await fails(A, "insert into public.budget_transactions (user_id, type, amount, category, occurred_on) values ($1, 'expense', 0, 'food', '2026-11-01')", [A]);
    await fails(A, "insert into public.budget_transactions (user_id, type, amount, category, occurred_on) values ($1, 'refund', 5, 'food', '2026-11-01')", [A]);
    await fails(A, "insert into public.budget_transactions (user_id, type, amount, currency, category, occurred_on) values ($1, 'income', 5, 'azn', 'job', '2026-11-01')", [A]);
    await fails(A, "insert into public.budget_transactions (user_id, type, amount, category, occurred_on, note) values ($1, 'income', 5, 'job', '2026-11-01', $2)", [A, "x".repeat(81)]);
    await fails(A, "insert into public.student_courses (user_id, name, total_hours) values ($1, 'x', 0)", [A]);
    await fails(A, "insert into public.gpa_terms (user_id, term_label, scale_id, total_credits) values ($1, '2026 fall', 'az', 1)", [A]); // unique per user and label
  });

  it("caps rows per user", async () => {
    await db.query("insert into public.student_courses (user_id, name, total_hours) select $1, 'c' || g, 10 from generate_series(1, 39) g", [A]);
    await fails(A, "insert into public.student_courses (user_id, name, total_hours) values ($1, 'one too many', 10)", [A]);
  });

  it("at the cap an upsert of an existing row still works, a new row over the cap fails", async () => {
    const id = (await as(A, "select id from public.student_courses limit 1")).rows[0]!.id;
    await as(A, "insert into public.student_courses (id, user_id, name, total_hours) values ($1, $2, 'renamed', 10) on conflict (id) do update set name = excluded.name", [id, A]);
    expect((await as(A, "select name from public.student_courses where id = $1", [id])).rows[0]!.name).toBe("renamed");
    await fails(A, "insert into public.student_courses (user_id, name, total_hours) values ($1, 'new', 10)", [A]);
    await fails(A, "insert into public.student_courses (user_id, name, total_hours, missed_hours) values ($1, 'x', 10, 11)", [A]);
  });

  it("account purge cascades to all four tables", async () => {
    for (const t of TABLES) expect((await db.query(`select 1 from public.${t} where user_id = $1`, [A])).rows.length, t).toBeGreaterThan(0);
    await db.query("delete from auth.users where id = $1", [A]);
    for (const t of TABLES) expect((await db.query(`select 1 from public.${t} where user_id = $1`, [A])).rows, t).toEqual([]);
  });
});
