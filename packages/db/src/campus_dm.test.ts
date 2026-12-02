import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb } from "./harness";

// Migration 20260101006200 (Campus DMs). Everything client-side runs as `authenticated` with auth.uid() set.

let db: PGlite;
const U = (k: number) => `00000000-0000-4000-8000-00000000e${String(k).padStart(3, "0")}`;
const [MOD, A, B, C, D, E, F, X, R1, R2, R3, Y, Z] = Array.from({ length: 13 }, (_, i) => U(i + 1)) as string[] as [string, string, string, string, string, string, string, string, string, string, string, string, string];

const raw = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, any>>(sql, params)).rows;
const run = (uid: string, sql: string, params: unknown[] = []) => asUser(db, uid, (tx) => tx.query<Record<string, any>>(sql, params));
const rows = async (uid: string, sql: string, params: unknown[] = []) => (await run(uid, sql, params)).rows;
const one = async (uid: string, sql: string, params: unknown[] = []) => (await rows(uid, sql, params))[0]!;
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
const open = async (uid: string, other: string, listing: string | null = null) => (await one(uid, "select public.dm_open_thread($1, $2) as id", [other, listing])).id as string;
const send = async (uid: string, t: string, body: string) => (await one(uid, "select public.dm_send($1, $2) as id", [t, body])).id as string;
const threads = (uid: string) => rows(uid, "select * from public.dm_list_threads()");
const has = async (uid: string, t: string) => (await threads(uid)).filter((x) => x.thread_id === t);
const msgs = (uid: string, t: string) => rows(uid, "select * from public.dm_list_messages($1)", [t]);
const notifs = (uid: string, key: string) => raw("select params from public.notifications where user_id = $1 and template_key = $2", [uid, key]);

beforeAll(async () => {
  db = await createTestDb({ seed: false });
  for (const [i, u] of [MOD, A, B, C, D, E, F, X, R1, R2, R3, Y, Z].entries()) {
    await raw("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [u, `dm${i}@example.test`, JSON.stringify({ display_name: `DmUser${i}` })]);
  }
  await raw("update public.profiles set role = 'moderator' where id = $1", [MOD]);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("campus DMs", () => {
  it("opens, sends and lists for both sides; anon denied; third user shut out", async () => {
    const t = await open(A, B);
    expect(await open(B, A)).toBe(t); // same pair, same thread
    expect(await threads(B)).toHaveLength(0); // recipient sees no empty request
    expect((await threads(A))[0]).toMatchObject({ thread_id: t, other_id: B, status: "request", is_initiator: true });
    const m1 = await send(A, t, "hello B");
    const lb = await threads(B);
    expect(lb[0]).toMatchObject({ thread_id: t, other_id: A, is_initiator: false, last_message: "hello B", unread_count: 1 });
    expect((await one(B, "select public.dm_unread_total() as n")).n).toBe(1);
    expect((await msgs(B, t)).map((m) => m.body)).toEqual(["hello B"]);
    expect((await msgs(B, t))[0]!.id).toBe(m1);
    await run(B, "select public.dm_mark_read($1)", [t]);
    expect((await one(B, "select public.dm_unread_total() as n")).n).toBe(0);

    await expect(asAnon(db, (tx) => tx.query("select public.dm_open_thread($1)", [A]))).rejects.toThrow(/permission denied/);
    await expect(asAnon(db, (tx) => tx.query("select * from public.dm_list_threads()"))).rejects.toThrow(/permission denied/);
    expect(await fails(C, "select * from public.dm_list_messages($1)", [t])).toMatch(/not available/);
    expect(await fails(C, "select public.dm_send($1, 'intrude')", [t])).toMatch(/not available/);
    expect(await fails(C, "select public.dm_mark_read($1)", [t])).toMatch(/not available/);
    expect(await threads(C)).toHaveLength(0);
    expect(await fails(A, "select public.dm_open_thread($1)", [A])).toMatch(/invalid user/);
  });

  it("denies direct table access to clients", async () => {
    const t = await open(A, B);
    for (const tbl of ["dm_threads", "dm_participants", "dm_messages"]) {
      expect(await fails(A, `select * from public.${tbl}`)).toMatch(/permission denied/);
    }
    expect(await fails(A, "insert into public.dm_messages (thread_id, sender_id, body) values ($1, $2, 'x')", [t, A])).toMatch(/permission denied/);
    expect(await fails(A, "update public.dm_threads set status = 'accepted'")).toMatch(/permission denied/);
  });

  it("block in either direction hides the thread and gives the same generic error", async () => {
    const t = await open(D, E);
    await send(D, t, "hi E");
    expect(await threads(E)).toHaveLength(1);
    await run(E, "select public.block_user($1)", [D]);
    expect(await threads(E)).toHaveLength(0);
    expect(await threads(D)).toHaveLength(0);
    const e1 = await fails(D, "select public.dm_send($1, 'still there?')", [t]);
    const e2 = await fails(E, "select public.dm_send($1, 'still there?')", [t]);
    const e3 = await fails(D, "select public.dm_open_thread($1)", [E]);
    const e4 = await fails(E, "select public.dm_open_thread($1)", [D]);
    const e5 = await fails(D, "select public.dm_open_thread($1)", [U(999)]); // missing user
    for (const e of [e1, e2, e3, e4, e5]) expect(e).toBe("not available");
    await run(E, "select public.unblock_user($1)", [D]);
    expect(await threads(E)).toHaveLength(1);
  });

  it("initiator is capped at 3 messages until the recipient replies, which accepts", async () => {
    const t = await open(A, F);
    for (const n of [1, 2, 3]) await send(A, t, `req ${n}`);
    expect(await fails(A, "select public.dm_send($1, 'req 4')", [t])).toMatch(/request pending/);
    await send(F, t, "ok, hi");
    expect((await threads(A))[0]).toMatchObject({ thread_id: t, status: "accepted" });
    await send(A, t, "req 4"); // no cap once accepted
    expect(await msgs(A, t)).toHaveLength(5);
    expect((await notifs(F, "dm_request")).length).toBe(1); // unread request notification not repeated
    expect((await notifs(A, "dm_message"))[0]!.params).toMatchObject({ thread_id: t, user_id: F });
  });

  it("decline blocks further sends and stays declined", async () => {
    const t = await open(B, C);
    await send(B, t, "can we talk?");
    expect(await fails(B, "select public.dm_respond($1, true)", [t])).toMatch(/cannot respond/); // initiator cannot answer
    await run(C, "select public.dm_respond($1, false)", [t]);
    expect(await fails(B, "select public.dm_send($1, 'please')", [t])).toMatch(/declined/);
    expect(await fails(C, "select public.dm_send($1, 'hm')", [t])).toMatch(/declined/);
    expect(await open(B, C)).toBe(t);
    expect((await one(B, "select status from public.dm_list_threads() where thread_id = $1", [t])).status).toBe("declined");
    expect(await fails(C, "select public.dm_respond($1, true)", [t])).toMatch(/cannot respond/);
  });

  it("mute and hide are per participant, invisible to the other side; mute suppresses the notification", async () => {
    const t = await open(C, D);
    await run(D, "select public.dm_set_muted($1, true)", [t]);
    await send(C, t, "muted hello");
    expect(await notifs(D, "dm_request")).toHaveLength(0);
    expect((await has(D, t))[0]).toMatchObject({ muted: true });
    expect((await has(C, t))[0]).toMatchObject({ muted: false });
    expect(Object.keys((await has(C, t))[0]!)).not.toContain("other_muted");
    await run(D, "select public.dm_set_muted($1, false)", [t]);
    await send(C, t, "unmuted hello");
    expect(await notifs(D, "dm_request")).toHaveLength(1);
    await run(D, "select public.dm_hide_thread($1)", [t]);
    expect(await has(D, t)).toHaveLength(0);
    expect(await has(C, t)).toHaveLength(1);
    await send(C, t, "knock knock"); // new message un-hides
    expect(await has(D, t)).toHaveLength(1);
  });

  it("soft delete: sender only, body becomes null for readers", async () => {
    const t = await open(E, F);
    const m = await send(E, t, "oops secret");
    expect(await fails(F, "select public.dm_delete_message($1)", [m])).toMatch(/not available/);
    await run(E, "select public.dm_delete_message($1)", [m]);
    for (const u of [E, F]) {
      expect((await msgs(u, t))[0]).toMatchObject({ id: m, body: null });
    }
    expect((await threads(F))[0]!.last_message).toBeNull();
    expect((await raw("select deleted_at from public.dm_messages where id = $1", [m]))[0]!.deleted_at).not.toBeNull();
  });

  it("reports store a snapshot, only for the non-sender participant; staff see it in the queue", async () => {
    const t = await open(A, C);
    const m = await send(A, t, "report me");
    expect(await fails(A, "select public.report_content('dm_message', $1, 'spam', 'my own')", [m])).toMatch(/own content/);
    expect(await fails(D, "select public.report_content('dm_message', $1, 'spam', 'not mine')", [m])).toMatch(/not found/);
    const rid = (await one(C, "select public.report_content('dm_message', $1, 'harassment', 'rude') as id", [m])).id;
    const rep = (await raw("select dm_message_id, snapshot, reported_user_id, post_id from public.reports where id = $1", [rid]))[0]!;
    expect(rep).toMatchObject({ dm_message_id: m, snapshot: "report me", reported_user_id: null, post_id: null });
    expect(await fails(C, "select public.report_content('dm_message', $1, 'harassment', 'again')", [m])).toMatch(/already have an open report/);
    const q = (await rows(MOD, "select * from public.admin_reports_queue('open', 50, 0)")).find((r) => r.report_id === rid)!;
    expect(q).toMatchObject({ target_kind: "dm_message", target_id: m, snapshot: "report me" });
    expect(await fails(MOD, "select * from public.dm_messages")).toMatch(/permission denied/);
    expect(await fails(MOD, "select * from public.dm_list_messages($1)", [t])).toMatch(/not available/);
    await expect(run(MOD, "select public.community_resolve_report($1, 'dismissed')", [rid])).rejects.toThrow(/report not found/);
  });

  it("3 distinct reporters within 7 days restrict new thread creation", async () => {
    const first: string[] = [];
    for (const r of [R1, R2, R3]) {
      const t = await open(X, r);
      first.push(await send(X, t, `spam for ${r.slice(-3)}`));
    }
    for (const [i, r] of [R1, R2].entries()) await run(r, "select public.report_content('dm_message', $1, 'spam', 'spam!')", [first[i]!]);
    expect(await open(X, Y)).toBeTruthy(); // two reporters: still allowed
    await run(R3, "select public.report_content('dm_message', $1, 'spam', 'spam!')", [first[2]!]);
    expect(await fails(X, "select public.dm_open_thread($1)", [Z])).toMatch(/temporarily restricted/);
    expect(await open(X, R1)).toBeTruthy(); // existing threads keep working
  });

  it("clients cannot forge DM reports by direct insert; the RPC path still works", async () => {
    const t = await open(E, F);
    const m = await send(E, t, "forge target");
    const ins = "insert into public.reports (reporter_id, dm_message_id, snapshot, category, reason) values ($1, $2, 'FORGED', 'harassment', 'abc')";
    expect(await fails(F, ins, [F, m])).toMatch(/row-level security/);
    expect(await fails(Z, "insert into public.reports (reporter_id, snapshot, category, reason) values ($1, 'floating', 'spam', 'abc')", [Z])).toMatch(/row-level security/);
    await run(F, "select public.report_content('dm_message', $1, 'spam', 'legit report')", [m]);
    expect((await raw("select snapshot from public.reports where dm_message_id = $1", [m]))[0]!.snapshot).toBe("forge target");
  });

  it("duplicate-body guard is per thread", async () => {
    const t1 = await open(Y, Z);
    const t2 = await open(Y, F);
    await send(Y, t1, "same text everywhere");
    await send(Y, t2, "same text everywhere");
    expect(await fails(Y, "select public.dm_send($1, $2)", [t1, "same text everywhere"])).toMatch(/duplicate content/);
  });

  it("the recipient can report a message the sender already soft-deleted (stored body is the snapshot)", async () => {
    const t = await open(D, F);
    const m = await send(D, t, "deleted insult");
    await run(D, "select public.dm_delete_message($1)", [m]);
    await run(F, "select public.report_content('dm_message', $1, 'harassment', 'it was rude')", [m]);
    expect((await raw("select snapshot from public.reports where dm_message_id = $1", [m]))[0]!.snapshot).toBe("deleted insult");
    expect(await fails(Z, "select public.report_content('dm_message', $1, 'spam', 'outsider')", [m])).toMatch(/not found/);
  });
});
