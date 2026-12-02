import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb } from "./harness";

// Migration 20260101006500 (opt-in AI memory).
let db: PGlite;
const A = "00000000-0000-4000-8000-00000000f001";
const B = "00000000-0000-4000-8000-00000000f002";
const raw = async (sql: string, p: unknown[] = []) => (await db.query<Record<string, any>>(sql, p)).rows;
const rows = async (uid: string, sql: string, p: unknown[] = []) => (await asUser(db, uid, (tx) => tx.query<Record<string, any>>(sql, p))).rows;
const fails = (uid: string, sql: string, p: unknown[] = []) => asUser(db, uid, (tx) => tx.query(sql, p));
const svc = async (sql: string, p: unknown[] = []) => {
  await db.query("set role service_role");
  try {
    return (await db.query<Record<string, any>>(sql, p)).rows;
  } finally {
    await db.query("reset role");
  }
};

beforeAll(async () => {
  db = await createTestDb({ seed: false });
  for (const [i, u] of [A, B].entries()) await raw("insert into auth.users (id, email) values ($1, $2)", [u, `mem${i}@example.test`]);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("ai memory", () => {
  it("is off by default; owner-only; direct writes and anon denied", async () => {
    expect((await rows(A, "select public.ai_memory_status() as s"))[0]!.s).toBe(false);
    await expect(fails(A, "select public.ai_memory_add('goals', 'x')")).rejects.toThrow(/memory disabled/);
    await rows(A, "select public.ai_memory_set_enabled(true, 'web')");
    await rows(A, "select public.ai_memory_add('goals', 'Pass calculus')");
    expect(await rows(B, "select * from public.ai_memory_list()")).toHaveLength(0);
    expect(await rows(B, "select * from public.ai_memory")).toHaveLength(0);
    await expect(fails(A, "insert into public.ai_memory (user_id, content) values ($1, 'x')", [A])).rejects.toThrow(/permission denied/);
    await expect(fails(A, "update public.profiles set ai_memory_enabled = false where id = $1", [A])).rejects.toThrow(/ai_memory_set_enabled/);
    await expect(asAnon(db, (tx) => tx.query("select * from public.ai_memory_list()"))).rejects.toThrow(/permission denied/);
    const id = (await rows(A, "select id from public.ai_memory_list()"))[0]!.id;
    await expect(fails(B, "select public.ai_memory_delete($1)", [id])).rejects.toThrow(/not available/);
  });

  it("assistant insert refused while disabled; enabling records consent; disabling keeps rows", async () => {
    await rows(A, "select public.ai_memory_set_enabled(false)");
    await expect(svc("select public.ai_memory_service_add($1, 'goals', 'x')", [A])).rejects.toThrow(/memory disabled/);
    expect(await svc("select * from public.ai_memory_service_list($1)", [A])).toHaveLength(0);
    await rows(A, "select public.ai_memory_set_enabled(true, 'web')");
    await svc("select public.ai_memory_service_add($1, 'courses', 'Takes CS101')", [A]);
    expect((await svc("select * from public.ai_memory_service_list($1)", [A])).map((r) => r.content).sort()).toEqual(["Pass calculus", "Takes CS101"]);
    await rows(A, "select public.ai_memory_set_enabled(false)");
    expect(await rows(A, "select * from public.ai_memory_list()")).toHaveLength(2);
    expect(await svc("select * from public.ai_memory_service_list($1)", [A])).toHaveLength(0);
    expect((await raw("select action from public.user_consents where user_id = $1 and consent_type = 'ai_memory' order by id", [A])).map((r) => r.action)).toEqual(["granted", "withdrawn", "granted", "withdrawn"]);
    expect((await raw("select ai_memory_consented_at from public.profiles where id = $1", [A]))[0]!.ai_memory_consented_at).not.toBeNull();
  });

  it("update/delete/clear by category; invalid input rejected", async () => {
    await rows(A, "select public.ai_memory_set_enabled(true, 'web')");
    const l = await rows(A, "select * from public.ai_memory_list()");
    const goal = l.find((r) => r.category === "goals")!;
    await rows(A, "select public.ai_memory_update($1, 'Pass calculus II')", [goal.id]);
    expect((await rows(A, "select content from public.ai_memory_list() where id = $1", [goal.id]))[0]!.content).toBe("Pass calculus II");
    expect((await rows(A, "select public.ai_memory_clear('courses') as n"))[0]!.n).toBe(1);
    expect(await rows(A, "select * from public.ai_memory_list()")).toHaveLength(1);
    await rows(A, "select public.ai_memory_delete($1)", [goal.id]);
    expect(await rows(A, "select * from public.ai_memory_list()")).toHaveLength(0);
    await expect(fails(A, "select public.ai_memory_add('bogus', 'x')")).rejects.toThrow();
    await expect(fails(A, "select public.ai_memory_add('other', '   ')")).rejects.toThrow();
  });

  it("caps at 100 rows per user; clear() empties", async () => {
    await rows(B, "select public.ai_memory_set_enabled(true, 'web')");
    for (let i = 0; i < 100; i++) await rows(B, "select public.ai_memory_add('other', $1)", [`fact ${i}`]);
    await expect(fails(B, "select public.ai_memory_add('other', 'one too many')")).rejects.toThrow(/memory limit/);
    expect((await rows(B, "select public.ai_memory_clear() as n"))[0]!.n).toBe(100);
  });
});
