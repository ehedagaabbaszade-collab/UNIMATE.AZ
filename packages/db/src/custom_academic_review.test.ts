import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, createTestDb, ids, seedFixtures } from "./harness";

let db: PGlite;
beforeAll(async () => {
  db = await createTestDb();
  await seedFixtures(db);
}, 120_000);
afterAll(async () => {
  await db.close();
});

const { alice: A, bob: B, carol: C, mod: MOD, admin: ADMIN } = ids;
type R = Record<string, any>;
const run = (uid: string, sql: string, params: unknown[] = []) => asUser(db, uid, (tx) => tx.query<R>(sql, params));
const raw = async (sql: string, params: unknown[] = []) => (await db.query<R>(sql, params)).rows;
const REASON = "custom entry review";

describe("admin custom academic review", () => {
  it("is admin-only (students and moderators get 42501)", async () => {
    const u = (await run(A, "select public.add_custom_university('Staff Only Uni') as id")).rows[0]!.id;
    for (const who of [A, MOD]) {
      await expect(run(who, "select * from public.admin_list_custom_academic()")).rejects.toMatchObject({ code: "42501" });
      await expect(run(who, "select public.admin_review_custom_academic('university', $1, 'reject', null, $2)", [u, REASON])).rejects.toMatchObject({ code: "42501" });
    }
    await expect(run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'reject', null, 'x')", [u])).rejects.toMatchObject({ code: "22023" });
  });

  it("lists pending entries with creator, profile count; merge re-points profiles and audits", async () => {
    const u = (await run(A, "select public.add_custom_university('Merge Me Institute') as id")).rows[0]!.id;
    await run(B, "select public.add_custom_university('merge me institute')"); // adopts: second creator
    await raw("update public.profiles set university_id = $1 where id in ($2, $3)", [u, A, B]);
    const row = (await run(ADMIN, "select * from public.admin_list_custom_academic('university')")).rows.find((r) => r.id === u)!;
    expect(row).toMatchObject({ entity: "university", creator_count: 2, profile_count: 2 });
    const canon = (await run(ADMIN, "select public.admin_upsert_university(null, 'Canonical Uni', null, null, 'university', 'state', null, $1) as id", [REASON])).rows[0]!.id;
    await expect(run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'merge', $2, $3)", [u, u, REASON])).rejects.toMatchObject({ code: "22023" });
    await run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'merge', $2, $3)", [u, canon, REASON]);
    expect((await raw("select count(*)::int as n from public.profiles where university_id = $1", [canon]))[0]!.n).toBe(2);
    expect(await raw("select review_status, merged_into from public.universities where id = $1", [u])).toEqual([{ review_status: "merged", merged_into: canon }]);
    const audit = await raw("select actor_id, metadata from public.audit_logs where action = 'academic.custom.merge' and entity_id = $1", [u]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: ADMIN, metadata: { reason: REASON, target: canon } });
    expect((await run(ADMIN, "select * from public.admin_list_custom_academic('university')")).rows.some((r) => r.id === u)).toBe(false);
    await expect(run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'reject', null, $2)", [u, REASON])).rejects.toMatchObject({ code: "55000" });
  });

  it("approve makes a major (and its faculty) canonical; needs an approved university", async () => {
    const u = (await run(A, "select public.add_custom_university('Approve Uni') as id")).rows[0]!.id;
    const m = (await run(A, "select public.add_custom_major($1, 'Approve Faculty', 'Approve Major') as id", [u])).rows[0]!.id;
    await expect(run(ADMIN, "select public.admin_review_custom_academic('major', $1, 'approve', null, $2)", [m, REASON])).rejects.toMatchObject({ code: "55000" });
    await run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'approve', null, $2)", [u, REASON]);
    await run(ADMIN, "select public.admin_review_custom_academic('major', $1, 'approve', null, $2)", [m, REASON]);
    expect((await run(B, "select id from public.majors where id = $1", [m])).rows).toHaveLength(1); // visible to everyone
    expect((await raw("select count(*)::int as n from public.faculties f join public.majors m on m.faculty_id = f.id where m.id = $1 and f.is_custom", [m]))[0]!.n).toBe(0);
  });

  it("reject keeps the creator's profile value but hides the name from others on campus", async () => {
    const u = (await run(C, "select public.add_custom_university('Rejected Uni') as id")).rows[0]!.id;
    const m = (await run(C, "select public.add_custom_major($1, 'Rej Faculty', 'Rejected Major') as id", [u])).rows[0]!.id;
    await raw("update public.profiles set university_id = $1, major_id = $2, campus_discoverable = true where id = $3", [u, m, C]);
    await run(ADMIN, "select public.admin_review_custom_academic('major', $1, 'reject', null, $2)", [m, REASON]);
    expect((await raw("select major_id from public.profiles where id = $1", [C]))[0]!.major_id).toBe(m);
    expect((await run(B, "select public.campus_profile($1) as p", [C])).rows[0]!.p.major_name).toBeNull();
    expect((await run(C, "select public.campus_profile($1) as p", [C])).rows[0]!.p.major_name).toBe("Rejected Major");
    expect((await run(B, "select id from public.majors where id = $1", [m])).rows).toHaveLength(0);
  });

  it("merge folds clashing faculty / major / course / university community into the target", async () => {
    const u = (await run(MOD, "select public.add_custom_university('Clash Custom Uni') as id")).rows[0]!.id;
    const canon = (await run(ADMIN, "select public.admin_upsert_university(null, 'Clash Canonical Uni', null, null, 'university', 'state', null, $1) as id", [REASON])).rows[0]!.id;
    const fac = async (uni: string) => (await raw("insert into public.faculties (university_id, name) values ($1, 'Law') returning id", [uni]))[0]!.id;
    const [fT, fD] = [await fac(canon), await fac(u)];
    const mT = (await raw("insert into public.majors (faculty_id, name) values ($1, 'Civil Law') returning id", [fT]))[0]!.id;
    const mD = (await raw("insert into public.majors (faculty_id, name) values ($1, 'Civil Law') returning id", [fD]))[0]!.id;
    const mOnly = (await raw("insert into public.majors (faculty_id, name) values ($1, 'Tax Law') returning id", [fD]))[0]!.id;
    const cT = (await raw("insert into public.courses (university_id, code, title) values ($1, 'L101', 'Intro') returning id", [canon]))[0]!.id;
    const cD = (await raw("insert into public.courses (university_id, code, title) values ($1, 'L101', 'Intro') returning id", [u]))[0]!.id;
    await raw("insert into public.enrollments (user_id, course_id, term) values ($1, $2, 't1'), ($1, $3, 't1'), ($4, $3, 't1')", [A, cT, cD, B]);
    const comT = (await raw("insert into public.communities (university_id, name, slug, kind, created_by) values ($1, 'Canon', 'clash-canon', 'university', $2) returning id", [canon, ADMIN]))[0]!.id;
    const comD = (await raw("insert into public.communities (university_id, name, slug, kind, created_by) values ($1, 'Custom', 'clash-custom', 'university', $2) returning id", [u, ADMIN]))[0]!.id;
    const post = (await raw("insert into public.posts (community_id, author_id, title, body) values ($1, $2, 'p', 'b') returning id", [comD, A]))[0]!.id;
    await raw("update public.profiles set university_id = $1, major_id = $2 where id = $3", [u, mD, A]);

    await run(ADMIN, "select public.admin_review_custom_academic('university', $1, 'merge', $2, $3)", [u, canon, REASON]);

    expect(await raw("select count(*)::int as n from public.faculties where id = $1", [fD])).toEqual([{ n: 0 }]);
    expect((await raw("select faculty_id from public.majors where id = $1", [mOnly]))[0]!.faculty_id).toBe(fT);
    expect(await raw("select count(*)::int as n from public.majors where id = $1", [mD])).toEqual([{ n: 0 }]);
    expect(await raw("select university_id, major_id from public.profiles where id = $1", [A])).toEqual([{ university_id: canon, major_id: mT }]);
    expect(await raw("select count(*)::int as n from public.courses where id = $1", [cD])).toEqual([{ n: 0 }]);
    expect((await raw("select user_id from public.enrollments where course_id = $1 order by 1", [cT])).map((r) => r.user_id).sort()).toEqual([A, B].sort());
    expect(await raw("select count(*)::int as n from public.communities where id = $1", [comD])).toEqual([{ n: 0 }]);
    expect((await raw("select community_id from public.posts where id = $1", [post]))[0]!.community_id).toBe(comT);

    // open_university: re-adding the merged name resolves to the target, not the merged row.
    expect((await run(C, "select public.add_custom_university('Clash Custom Uni') as id")).rows[0]!.id).toBe(u === canon ? u : (await raw("select merged_into from public.universities where id = $1", [u]))[0]!.merged_into);
  });

  it("major merge must stay in the same university", async () => {
    const mk = async (n: string) => (await run(B, "select public.add_custom_university($1) as id", [n])).rows[0]!.id;
    const [u1, u2] = [await mk("Same Uni One"), await mk("Same Uni Two")];
    const mA = (await run(B, "select public.add_custom_major($1, 'Faculty F', 'Major X') as id", [u1])).rows[0]!.id;
    const mB = (await raw("insert into public.majors (faculty_id, name) select f.id, 'Official Y' from public.faculties f join public.universities x on x.id = f.university_id where not x.is_custom limit 1 returning id"))[0]!.id;
    await expect(run(ADMIN, "select public.admin_review_custom_academic('major', $1, 'merge', $2, $3)", [mA, mB, REASON])).rejects.toMatchObject({ code: "22023" });
    void u2;
  });
});
