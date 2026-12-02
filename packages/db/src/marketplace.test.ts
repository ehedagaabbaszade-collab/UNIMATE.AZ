import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb } from "./harness";

// Migration 20260101006300 (Marketplace). Everything client-side runs as `authenticated` with auth.uid() set.

let db: PGlite;
const U = (k: number) => `00000000-0000-4000-8000-00000000f${String(k).padStart(3, "0")}`;
const [MOD, A, B, C, R1, R2, R3, S2, Y1, Y2, Y3, N1, N2] = Array.from({ length: 13 }, (_, i) => U(i + 1)) as string[] as [
  string, string, string, string, string, string, string, string, string, string, string, string, string,
];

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
const create = async (uid: string, title: string, desc = "good condition", price = 10, photos: string[] = []) =>
  (await one(uid, "select public.listing_create($1, $2, $3, 'books', 'good', $4) as id", [title, desc, price, photos])).id as string;
const feed = (uid: string, ...args: unknown[]) =>
  rows(uid, "select * from public.listing_list($1, $2, $3, $4, $5)", [args[0] ?? null, args[1] ?? null, args[2] ?? null, args[3] ?? null, args[4] ?? null]);

beforeAll(async () => {
  db = await createTestDb({ seed: false });
  for (const [i, u] of [MOD, A, B, C, R1, R2, R3, S2, Y1, Y2, Y3, N1, N2].entries()) {
    await raw("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [u, `mk${i}@example.test`, JSON.stringify({ display_name: `MkUser${i}` })]);
  }
  await raw("update public.profiles set role = 'moderator' where id = $1", [MOD]);
  // Only reporters whose profile is older than 3 days count toward auto-hide / lockout; Y1-Y3 stay brand new.
  await raw("update public.profiles set created_at = now() - interval '10 days' where id <> all($1::uuid[])", [[Y1, Y2, Y3]]);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("marketplace", () => {
  it("creates, lists, filters and gets; anon denied; direct table access denied", async () => {
    const id = await create(A, "Calculus textbook", "50% off_sale", 25.5, [`${A}/p1.jpg`]);
    const l = (await feed(B)).find((x) => x.id === id)!;
    expect(l).toMatchObject({ seller_id: A, seller_name: "MkUser1", title: "Calculus textbook", currency: "AZN", status: "active" });
    expect(Number(l.price)).toBe(25.5);
    expect((await feed(B, "calculus")).map((x) => x.id)).toContain(id);
    expect(await feed(B, "calculus", "electronics")).toHaveLength(0);
    expect(await feed(B, "calculus", null, null, 100)).toHaveLength(0); // min price filter
    expect(await feed(B, "5%")).toHaveLength(0); // LIKE wildcard is escaped (unescaped it would match "50")
    expect((await feed(B, "50% off_")).map((x) => x.id)).toContain(id);
    expect((await one(B, "select * from public.listing_get($1)", [id])).title).toBe("Calculus textbook");
    expect((await rows(A, "select * from public.listing_my()")).map((x) => x.id)).toContain(id);

    await expect(asAnon(db, (tx) => tx.query("select * from public.listing_list()"))).rejects.toThrow(/permission denied/);
    await expect(asAnon(db, (tx) => tx.query("select * from public.listing_get($1)", [id]))).rejects.toThrow(/permission denied/);
    expect(await fails(A, "select * from public.listings")).toMatch(/permission denied/);
    expect(await fails(A, "insert into public.listings (seller_id, title, price, category) values ($1, 'abc', 1, 'books')", [A])).toMatch(/permission denied/);
    expect(await fails(A, "update public.listings set price = 1")).toMatch(/permission denied/);
    expect(await fails(A, "select public.listing_create('ab', '', 1, 'books', null, '{}')")).toMatch(/invalid listing/);
    expect(await fails(A, "select public.listing_create('Valid title', '', 1, 'cars', null, '{}')")).toMatch(/check constraint/);
    expect(await fails(A, "select public.listing_create('Valid title', '', 200000, 'books', null, '{}')")).toMatch(/invalid listing/);
  });

  it("only the seller can update, mark sold, reactivate and delete; sold stays visible, removed does not", async () => {
    const id = await create(A, "Desk lamp");
    expect(await fails(B, "select public.listing_mark_sold($1)", [id])).toMatch(/not available/);
    expect(await fails(B, "select public.listing_update($1, 'Hacked title', '', 1, 'books', null, '{}')", [id])).toMatch(/not available/);
    expect(await fails(B, "select public.listing_delete($1)", [id])).toMatch(/not available/);
    await run(A, "select public.listing_update($1, 'Desk lamp LED', 'new desc', 12, 'furniture', 'like_new', '{}')", [id]);
    await run(A, "select public.listing_mark_sold($1)", [id]);
    expect(await feed(B, "lamp")).toHaveLength(0);
    expect((await one(B, "select * from public.listing_get($1)", [id])).status).toBe("sold");
    await run(A, "select public.listing_reactivate($1)", [id]);
    expect(await feed(B, "lamp")).toHaveLength(1);
    await run(A, "select public.listing_delete($1)", [id]);
    expect(await fails(B, "select * from public.listing_get($1)", [id])).toMatch(/not available/);
    expect((await one(A, "select * from public.listing_get($1)", [id])).status).toBe("removed");
    expect(await fails(A, "select public.listing_update($1, 'Revived title', '', 1, 'books', null, '{}')", [id])).toMatch(/not available/);
  });

  it("rejects photo paths outside the seller's folder", async () => {
    for (const p of [`${B}/x.jpg`, "x.jpg", `${A}/../${B}/x.jpg`, `${A}/`]) {
      expect(await fails(A, "select public.listing_create('Photo test', '', 1, 'books', null, $1)", [[p]]), p).toMatch(/invalid photo path/);
    }
    expect(await fails(A, "select public.listing_create('Photo test', '', 1, 'books', null, $1)", [Array(7).fill(`${A}/a.jpg`)])).toMatch(/too many photos/);
    await create(A, "Photo ok", "", 1, [`${A}/a.jpg`, `${A}/b.png`]);
  });

  it("blocked pairs (either direction) disappear from list and get", async () => {
    const id = await create(C, "Blocked seller item");
    expect((await feed(B, "Blocked seller")).length).toBe(1);
    await run(B, "select public.block_user($1)", [C]);
    expect(await feed(B, "Blocked seller")).toHaveLength(0);
    expect(await fails(B, "select * from public.listing_get($1)", [id])).toMatch(/not available/);
    expect((await feed(A, "Blocked seller")).length).toBe(1); // third parties unaffected
    await run(B, "select public.unblock_user($1)", [C]);
    await run(C, "select public.block_user($1)", [B]); // reverse direction
    expect(await feed(B, "Blocked seller")).toHaveLength(0);
    await run(C, "select public.unblock_user($1)", [B]);
  });

  it("chat with seller: buyer opens a listing thread; seller-to-self and wrong user fail", async () => {
    const id = await create(A, "Chat item");
    const t = (await one(B, "select public.dm_open_thread($1, $2) as id", [A, id])).id;
    expect((await one(B, "select public.dm_open_thread($1, $2) as id", [A, id])).id).toBe(t);
    expect((await raw("select listing_id from public.dm_threads where id = $1", [t]))[0]!.listing_id).toBe(id);
    expect(await fails(A, "select public.dm_open_thread($1, $2)", [B, id])).toMatch(/not available/); // seller towards buyer
    expect(await fails(A, "select public.dm_open_thread($1, $2)", [A, id])).toMatch(/invalid user/);
    expect(await fails(B, "select public.dm_open_thread($1, $2)", [C, id])).toMatch(/not available/); // wrong p_user
    expect(await fails(B, "select public.dm_open_thread($1, $2)", [A, U(999)])).toMatch(/not available/); // missing listing
    await run(A, "select public.listing_delete($1)", [id]);
    expect(await fails(C, "select public.dm_open_thread($1, $2)", [A, id])).toMatch(/not available/); // removed
  });

  it("duplicate content and the daily rate limit are enforced", async () => {
    await create(S2, "Same thing", "same body");
    expect(await fails(S2, "select public.listing_create('SAME thing', 'same body', 5, 'books', null, '{}')")).toMatch(/duplicate content/);
    for (let i = 1; i < 10; i++) await create(S2, `Item number ${i}`, `body ${i}`);
    expect(await fails(S2, "select public.listing_create('Item number 11', 'body 11', 5, 'books', null, '{}')")).toMatch(/rate limit/);
  });

  it("3 distinct reporters hide a listing, notify the seller, and restrict new listings; staff queue and status", async () => {
    const id = await create(B, "Dodgy goods", "too good");
    expect(await fails(B, "select public.report_content('listing', $1, 'spam', 'mine')", [id])).toMatch(/own content/);
    const rid = (await one(R1, "select public.report_content('listing', $1, 'spam', 'looks fake') as id", [id])).id;
    expect(await fails(R1, "select public.report_content('listing', $1, 'spam', 'again')", [id])).toMatch(/already have an open report/);
    await run(R2, "select public.report_content('listing', $1, 'spam', 'fake')", [id]);
    expect((await one(A, "select status from public.listing_get($1)", [id])).status).toBe("active");
    await run(R3, "select public.report_content('listing', $1, 'spam', 'fake!')", [id]);
    expect((await one(B, "select status from public.listing_get($1)", [id])).status).toBe("hidden"); // seller still sees it
    expect(await fails(A, "select * from public.listing_get($1)", [id])).toMatch(/not available/);
    expect((await feed(A, "Dodgy")).length).toBe(0);
    const n = await raw("select params from public.notifications where user_id = $1 and template_key = 'listing_hidden'", [B]);
    expect(n).toHaveLength(1);
    expect(n[0]!.params).toMatchObject({ title: "Dodgy goods", listing_id: id });
    expect(await fails(B, "select public.listing_create('Another item', 'x', 1, 'books', null, '{}')")).toMatch(/temporarily restricted/);
    expect(await fails(B, "select public.listing_update($1, 'Dodgy goods', '', 1, 'books', null, '{}')", [id])).toMatch(/not available/); // hidden: no edits

    const q = (await rows(MOD, "select * from public.admin_reports_queue('open', 100, 0)")).find((r) => r.report_id === rid)!;
    expect(q).toMatchObject({ target_kind: "listing", target_id: id, snapshot: "Dodgy goods" });
    expect(await fails(A, "select public.admin_set_listing_status($1, 'active', 'fine on review')", [id])).toMatch(/moderator privileges/);
    expect(await fails(MOD, "select public.admin_set_listing_status($1, 'active', 'x')", [id])).toMatch(/reason/);
    expect((await one(MOD, "select public.admin_set_listing_status($1, 'active', 'fine on review') as ok", [id])).ok).toBe(true);
    expect((await feed(A, "Dodgy")).length).toBe(1);
    const log = await raw("select action from public.audit_logs where entity_type = 'listing' and entity_id = $1", [id]);
    expect(log[0]).toMatchObject({ action: "listing.active" });
  });

  it("brand-new reporter accounts do not auto-hide or lock out a seller", async () => {
    const id = await create(N1, "Young target", "legit");
    for (const r of [Y1, Y2, Y3]) await run(r, "select public.report_content('listing', $1, 'spam', 'brigading')", [id]);
    expect((await one(A, "select status from public.listing_get($1)", [id])).status).toBe("active");
    expect(await create(N1, "Still allowed", "no lockout")).toBeTruthy();
  });

  it("staff restoring a listing dismisses its open reports", async () => {
    const id = await create(N2, "Restore me", "fine");
    for (const r of [R1, R2, R3]) await run(r, "select public.report_content('listing', $1, 'spam', 'meh')", [id]);
    expect((await one(N2, "select status from public.listing_get($1)", [id])).status).toBe("hidden");
    await run(MOD, "select public.admin_set_listing_status($1, 'active', 'looks fine')", [id]);
    expect((await raw("select distinct status::text as s from public.reports where listing_id = $1", [id])).map((r) => r.s)).toEqual(["dismissed"]);
    expect(await create(N2, "Allowed again", "no lockout")).toBeTruthy();
  });

  it("clients cannot forge reports by direct insert", async () => {
    const id = await create(N1, "Forge target", "x");
    const base = "insert into public.reports (reporter_id, category, reason, ";
    expect(await fails(R1, base + "listing_id) values ($1, 'spam', 'abc', $2)", [R1, id])).toMatch(/row-level security/);
    expect(await fails(R1, base + "snapshot) values ($1, 'spam', 'abc', 'floating')", [R1])).toMatch(/row-level security/);
    await run(R1, "select public.report_content('listing', $1, 'spam', 'via rpc')", [id]);
  });

  it("a declined request blocks new listing-request threads from the same initiator", async () => {
    const t = (await one(C, "select public.dm_open_thread($1) as id", [N1])).id;
    await run(C, "select public.dm_send($1, 'hello')", [t]);
    await run(N1, "select public.dm_respond($1, false)", [t]);
    const lst = (await raw("select id from public.listings where seller_id = $1 and title = 'Young target'", [N1]))[0]!.id;
    expect(await fails(C, "select public.dm_open_thread($1, $2)", [N1, lst])).toMatch(/not available/);
  });

  it("listing photo paths must be exactly <uid>/<file>", async () => {
    expect(await fails(N1, "select public.listing_create('Deep path', '', 1, 'books', null, $1)", [[`${N1}/sub/a.jpg`]])).toMatch(/invalid photo path/);
    expect(await create(N1, "Flat path", "ok", 1, [`${N1}/a.jpg`])).toBeTruthy();
    expect(await fails(N1, "insert into storage.objects (bucket_id, name, owner) values ('listing-photos', $1, $2)", [`${N1}/sub/a.jpg`, N1])).toMatch(/row-level security/);
  });

  it("storage: owner-only writes in own folder, any signed-in user can read, private bucket", async () => {
    const b = (await raw("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'listing-photos'"))[0]!;
    expect(b.public).toBe(false);
    expect(Number(b.file_size_limit)).toBe(5 * 1024 * 1024);
    expect([...b.allowed_mime_types].sort()).toEqual(["image/jpeg", "image/png", "image/webp"]);
    await run(A, "insert into storage.objects (bucket_id, name, owner) values ('listing-photos', $1, $2)", [`${A}/p.jpg`, A]);
    await fails(B, "insert into storage.objects (bucket_id, name, owner) values ('listing-photos', $1, $2)", [`${A}/evil.jpg`, B]);
    expect((await run(B, "select name from storage.objects where bucket_id = 'listing-photos'")).rows.map((r) => r.name)).toContain(`${A}/p.jpg`);
    await run(B, "delete from storage.objects where bucket_id = 'listing-photos' and name = $1", [`${A}/p.jpg`]);
    expect((await raw("select 1 from storage.objects where name = $1", [`${A}/p.jpg`])).length).toBe(1);
  });
});
