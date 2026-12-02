import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asService, asUserAal, createTestDb, ids, seedFixtures } from "./harness";

let db: PGlite;
beforeAll(async () => {
  db = await createTestDb();
  await seedFixtures(db);
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified'), ($2, 'unverified')", [ids.alice, ids.carol]);
}, 120_000);
afterAll(async () => {
  await db.close();
});

const { alice: A, bob: B, carol: C } = ids; // alice: verified factor; bob: none; carol: unverified factor only
const q = (uid: string, aal: "aal1" | "aal2", sql: string) => asUserAal(db, uid, aal, (tx) => tx.query<Record<string, any>>(sql));

describe("MFA enforced in the database", () => {
  it("verified factor + aal1: table reads return nothing, writes are rejected, RPCs raise", async () => {
    expect((await q(A, "aal1", "select id from public.profiles where id = '" + A + "'")).rows).toHaveLength(0);
    await expect(q(A, "aal1", "update public.profiles set bio = 'x' where id = '" + A + "'").then((r) => r.affectedRows)).resolves.toBe(0);
    await expect(q(A, "aal1", "select public.campus_profile('" + A + "')")).rejects.toMatchObject({ code: "42501", message: /mfa required/ });
    await expect(q(A, "aal1", "select public.add_custom_university('Mfa Test Uni')")).rejects.toMatchObject({ code: "42501" });
  });

  it("verified factor + aal2 works", async () => {
    expect((await q(A, "aal2", "select id from public.profiles where id = '" + A + "'")).rows).toHaveLength(1);
    await q(A, "aal2", "select public.campus_profile('" + A + "')");
    await q(A, "aal2", "select public.add_custom_university('Mfa Test Uni')");
  });

  it("users without a verified factor work at aal1; service_role is exempt", async () => {
    for (const u of [B, C]) expect((await q(u, "aal1", "select id from public.profiles where id = '" + u + "'")).rows).toHaveLength(1);
    await q(B, "aal1", "select public.campus_profile('" + B + "')");
    expect((await asService(db, (tx) => tx.query("select id from public.profiles where id = $1", [A]))).rows).toHaveLength(1);
  });

  it("storage.objects and SQL definer helpers are gated at aal1", async () => {
    await db.query("insert into storage.objects (bucket_id, name, owner) values ('avatars', $1, $2)", [`${A}/m.jpg`, A]);
    const sel = `select name from storage.objects where name = '${A}/m.jpg'`;
    expect((await q(A, "aal1", sel)).rows).toHaveLength(0);
    expect((await q(A, "aal2", sel)).rows).toHaveLength(1);
    expect((await q(A, "aal1", "select public.my_plan() as p")).rows[0]?.p).toBeNull();
    expect((await q(A, "aal1", "select public.export_my_profile()")).rows[0]?.export_my_profile ?? null).toBeNull();
  });

  it("guard: every RLS public table has mfa_required; every plpgsql definer RPC using auth.uid() checks mfa_ok", async () => {
    const t = await db.query<{ n: string }>(`select c.relname as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
      where s.nspname = 'public' and c.relkind in ('r','p') and c.relrowsecurity
        and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'mfa_required')`);
    expect(t.rows).toEqual([]);
    const f = await db.query<{ n: string }>(`select p.proname as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
      join pg_language l on l.oid = p.prolang
      where s.nspname = 'public' and p.prosecdef and l.lanname = 'plpgsql' and p.prorettype <> 'trigger'::regtype
        and p.prosrc like '%auth.uid()%' and p.prosrc not like '%mfa_ok()%'
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
        and p.proname not in ('mfa_ok')`);
    expect(f.rows).toEqual([]);
  });
});
