import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb } from "./harness";

// Migration 20260101006400 (Study Partner + announcements). Client calls run as `authenticated` with auth.uid() set.

let db: PGlite;
const U = (k: number) => `00000000-0000-4000-8000-00000000e${String(k).padStart(3, "0")}`;
const [ME, P1, P2, BLK, HID, OFF, STAFF, MOD, MEM] = Array.from({ length: 9 }, (_, i) => U(i + 1)) as string[] as [
  string, string, string, string, string, string, string, string, string,
];

const raw = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const run = (uid: string, sql: string, params: unknown[] = []) => asUser(db, uid, (tx) => tx.query<Record<string, any>>(sql, params));
const rows = async (uid: string, sql: string, params: unknown[] = []) => (await run(uid, sql, params)).rows;
const fails = async (uid: string, sql: string, params: unknown[] = []) => {
  let err: Error | null = null;
  try {
    await run(uid, sql, params);
  } catch (e) {
    err = e as Error;
  }
  expect(err, `expected failure: ${sql}`).not.toBeNull();
  return err!.message;
};
const upsert = (uid: string, subjects: string[], avail: string[] = [], mode = "both") =>
  run(uid, "select public.sp_upsert_profile($1, 'goals', $2, $3, null)", [subjects, avail, mode]);
const matches = (uid: string) => rows(uid, "select * from public.sp_matches()");

beforeAll(async () => {
  db = await createTestDb({ seed: false });
  for (const [i, u] of [ME, P1, P2, BLK, HID, OFF, STAFF, MOD, MEM].entries()) {
    await raw("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [u, `sp${i}@example.test`, JSON.stringify({ display_name: `SpUser${i}` })]);
  }
  await raw("update public.profiles set role = 'moderator' where id = $1", [STAFF]);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("study partner", () => {
  it("requires opt-in; anon and direct table access denied", async () => {
    await upsert(P1, ["math", "physics"], ["mon", "tue"], "online");
    expect(await matches(ME)).toHaveLength(0); // ME has no profile
    expect(await fails(ME, "select public.sp_set_active(true)")).toMatch(/not available/);
    expect(await fails(ME, "select * from public.study_partner_profiles")).toMatch(/permission denied/);
    expect(await fails(ME, "insert into public.study_partner_profiles (user_id, subjects) values ($1, '{ab}')", [ME])).toMatch(/permission denied/);
    await expect(asAnon(db, (tx) => tx.query("select * from public.sp_matches()"))).rejects.toThrow(/permission denied/);
    expect(await fails(ME, "select public.sp_upsert_profile('{}', '', '{}', 'online', null)")).toMatch(/invalid study partner profile/);
    expect(await fails(ME, "select public.sp_upsert_profile('{x}', '', '{}', 'online', null)")).toMatch(/invalid subject/);
    expect(await fails(ME, "select public.sp_upsert_profile('{math}', '', '{funday}', 'online', null)")).toMatch(/check constraint/);
    expect(await fails(ME, "select public.sp_upsert_profile('{math}', '', '{}', 'telepathy', null)")).toMatch(/check constraint/);
  });

  it("ranks by shared subjects, availability and mode; excludes self, blocked, hidden and inactive", async () => {
    await upsert(ME, ["math", "physics", "art"], ["mon"], "online");
    await upsert(P2, ["math"], ["sun"], "in_person"); // 3*1 + 0 + 0 = 3
    await upsert(BLK, ["math"], [], "both");
    await upsert(HID, ["math"], [], "both");
    await upsert(OFF, ["math"], [], "both");
    await raw("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [BLK, ME]);
    await raw("update public.profiles set campus_discoverable = false where id = $1", [HID]);
    await run(OFF, "select public.sp_set_active(false)");
    const m = await matches(ME);
    expect(m.map((r) => r.user_id)).toEqual([P1, P2]); // P1: 3*2 + 1 (mon) + 1 (online) = 8
    expect(m[0]).toMatchObject({ display_name: "SpUser1", score: 8, shared_subjects: ["math", "physics"] });
    expect(m[1]!.score).toBe(3);
    expect((await rows(ME, "select * from public.sp_get_mine()"))[0]).toMatchObject({ active: true, mode: "online" });
    await run(ME, "select public.sp_set_active(false)");
    expect(await matches(ME)).toHaveLength(0); // opted out: sees nothing
  });
});

describe("announcements", () => {
  let community: string;
  let oldPost: string;
  let pinned: string;
  const feed = (uid: string, before: string | null = null) =>
    rows(uid, "select * from public.community_feed($1, 20, $2)", [community, before]);

  beforeAll(async () => {
    community = (await raw("insert into public.communities (name, slug, created_by) values ('Ann', 'ann-test', $1) returning id", [ME]))[0]!.id;
    for (const [u, role] of [[MOD, "moderator"], [MEM, "member"]] as const) {
      await raw("insert into public.memberships (community_id, user_id, role, status) values ($1, $2, $3, 'active')", [community, u, role]);
    }
    oldPost = (await raw("insert into public.posts (community_id, author_id, title, body, created_at) values ($1, $2, 'older', 'body', now() - interval '2 days') returning id", [community, MEM]))[0]!.id;
    pinned = (await raw("insert into public.posts (community_id, author_id, title, body, created_at) values ($1, $2, 'newer', 'body', now() - interval '1 day') returning id", [community, MEM]))[0]!.id;
  });

  it("members cannot set; owner, moderator and staff can; pinned first in feed; authors cannot self-set directly", async () => {
    expect(await fails(MEM, "select public.post_set_announcement($1, true)", [oldPost])).toMatch(/moderator privileges required/);
    expect(await fails(ME, "select public.post_set_announcement($1, true, 31)", [oldPost])).toMatch(/invalid announcement/);
    await run(MEM, "update public.posts set is_announcement = true, pinned_until = now() + interval '1 day' where id = $1", [oldPost]);
    expect((await feed(MEM)).map((r) => r.id)).toEqual([pinned, oldPost]); // direct self-set is ignored

    await run(ME, "select public.post_set_announcement($1, true, 3)", [oldPost]); // owner
    let f = await feed(MEM);
    expect(f.map((r) => r.id)).toEqual([oldPost, pinned]);
    expect(f[0]).toMatchObject({ is_announcement: true });
    expect(f[0]!.pinned_until).not.toBeNull();
    // second page (cursor) skips the pinned post
    expect((await feed(MEM, new Date(Date.now()).toISOString())).map((r) => r.id)).toEqual([pinned]);

    await run(MOD, "select public.post_set_announcement($1, false)", [oldPost]); // moderator
    f = await feed(MEM);
    expect(f.map((r) => r.id)).toEqual([pinned, oldPost]);
    expect(f[1]).toMatchObject({ is_announcement: false, pinned_until: null });

    await run(STAFF, "select public.post_set_announcement($1, true, 0)", [pinned]); // staff; 0 days = already expired, not pinned
    expect((await feed(MEM)).map((r) => r.id)).toEqual([pinned, oldPost]);
    await expect(asAnon(db, (tx) => tx.query("select public.post_set_announcement($1, true)", [pinned]))).rejects.toThrow(/permission denied/);
  });

  it("staff changes are audited; community owner/moderator changes are not", async () => {
    const audit = (id: string) => raw("select actor_id, action from public.audit_logs where entity_type = 'post' and entity_id = $1 and action like 'post.%announce' order by created_at", [id]);
    expect(await audit(oldPost)).toHaveLength(0); // owner + community moderator earlier
    expect((await audit(pinned))[0]).toMatchObject({ actor_id: STAFF, action: "post.announce" });
    await run(STAFF, "select public.post_set_announcement($1, false)", [pinned]);
    expect((await audit(pinned)).map((r) => r.action)).toEqual(["post.announce", "post.unannounce"]);
  });

  it("at most 3 pinned announcements lead the first page; the rest page normally without being skipped", async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      ids.push((await raw("insert into public.posts (community_id, author_id, title, body, created_at, is_announcement, pinned_until) values ($1, $2, $3, 'body', now() - make_interval(hours => $4::int), true, now() + interval '1 day') returning id", [community, MEM, `pin${i}`, i]))[0]!.id);
    }
    const page = (before: string | null) => rows(MEM, "select * from public.community_feed($1, 4, $2)", [community, before]);
    const p1 = await page(null);
    expect(p1.map((r) => r.id)).toEqual(ids.slice(0, 4)); // 3 pinned, then pin4 in normal order
    const p2 = await page(new Date(p1[3]!.created_at).toISOString());
    expect(p2[0]!.id).toBe(ids[4]); // pin5 is not skipped
  });
});
