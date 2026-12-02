import { describe, expect, it } from "vitest";
import { campusErrorKey } from "@unimate/core";
import { parsePriceFilter, validateListing, validatePartner } from "./forms";
import { formatPrice, isPinnedAnnouncement, mapDmThread, mapListing, mapPartnerMatch, matchTier, mergeMessages, type DmMessage } from "./social-api";

const msg = (id: string, at: string, extra: Partial<DmMessage> = {}): DmMessage => ({ id, sender_id: "u", is_mine: false, body: id, created_at: at, deleted_at: null, ...extra });

describe("campus social api helpers", () => {
  it("formats AZN prices with a comma and the manat sign", () => {
    expect(formatPrice(12.5)).toBe("12,50 ₼");
    expect(formatPrice(0)).toBe("0,00 ₼");
  });
  it("coerces numeric strings from the server", () => {
    expect(mapListing({ price: "12.50", photos: null }).price).toBe(12.5);
    expect(mapListing({ price: "1", photos: ["u/a.jpg"] }).photos).toEqual(["u/a.jpg"]);
    expect(mapDmThread({ unread_count: "3" }).unread_count).toBe(3);
    expect(mapPartnerMatch({ score: "7", shared_subjects: null })).toMatchObject({ score: 7, shared_subjects: [] });
  });
  it("merges message pages oldest-first and lets a later copy (deletion) win", () => {
    const a = [msg("b", "2026-01-01T10:01:00Z"), msg("a", "2026-01-01T10:00:00Z")];
    const merged = mergeMessages(a, [msg("c", "2026-01-01T10:02:00Z"), msg("b", "2026-01-01T10:01:00Z", { body: null, deleted_at: "x" })]);
    expect(merged.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(merged[1]?.deleted_at).toBe("x");
  });
  it("maps match scores to tiers, never a number", () => {
    expect(matchTier(12)).toBe("high");
    expect(matchTier(6)).toBe("good");
    expect(matchTier(3)).toBe("possible");
  });
  it("highlights an announcement only while pinned", () => {
    const now = Date.parse("2026-01-10T00:00:00Z");
    expect(isPinnedAnnouncement({ is_announcement: true, pinned_until: "2026-01-11T00:00:00Z" }, now)).toBe(true);
    expect(isPinnedAnnouncement({ is_announcement: true, pinned_until: "2026-01-09T00:00:00Z" }, now)).toBe(false);
    expect(isPinnedAnnouncement({ is_announcement: false }, now)).toBe(false);
    expect(isPinnedAnnouncement({}, now)).toBe(false);
  });
  it("maps the new server errors to dedicated keys", () => {
    expect(campusErrorKey("not available")).toBe("unavailable");
    expect(campusErrorKey("request pending")).toBe("requestPending");
    expect(campusErrorKey("request declined")).toBe("requestDeclined");
    expect(campusErrorKey("temporarily restricted")).toBe("notAllowed");
  });
});

describe("listing form", () => {
  const ok = { title: "  Calculus book ", description: " Good shape ", price: "12,50", category: "books", condition: "", photos: ["u/a.jpg"] };
  it("accepts a valid listing and normalises it", () => {
    expect(validateListing(ok)).toEqual({ ok: true, value: { title: "Calculus book", description: "Good shape", price: 12.5, category: "books", condition: null, photos: ["u/a.jpg"] } });
  });
  it("reports the invalid fields by i18n key", () => {
    const r = validateListing({ ...ok, title: "ab", price: "-3", category: "cars", photos: Array(7).fill("p") });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual({ title: "campus.market.form.err.title", price: "campus.market.form.err.price", category: "campus.market.form.err.category", photos: "campus.market.form.err.photos" });
  });
  it("rejects prices above 100000 and more than two decimals", () => {
    expect(validateListing({ ...ok, price: "100000,01" }).ok).toBe(false);
    expect(validateListing({ ...ok, price: "1.234" }).ok).toBe(false);
    expect(validateListing({ ...ok, price: "100000" }).ok).toBe(true);
  });
  it("parses the price filter boxes", () => {
    expect(parsePriceFilter("")).toEqual({ value: null, bad: false });
    expect(parsePriceFilter("7,5")).toEqual({ value: 7.5, bad: false });
    expect(parsePriceFilter("abc")).toEqual({ value: null, bad: true });
  });
});

describe("study partner form", () => {
  it("lowercases, trims and de-duplicates subjects", () => {
    const r = validatePartner({ subjects: [" Calculus ", "calculus", "Physics"], goals: " pass ", availability: ["mon"], mode: "both", level: "" });
    expect(r).toEqual({ ok: true, value: { subjects: ["calculus", "physics"], goals: "pass", availability: ["mon"], mode: "both", level: null } });
  });
  it("needs 1 to 8 subjects of 2 to 60 characters", () => {
    expect(validatePartner({ subjects: [], goals: "", availability: [], mode: "online", level: "" }).ok).toBe(false);
    expect(validatePartner({ subjects: ["a"], goals: "", availability: [], mode: "online", level: "" }).ok).toBe(false);
    expect(validatePartner({ subjects: Array.from({ length: 9 }, (_, i) => `subject ${i}`), goals: "", availability: [], mode: "online", level: "" }).ok).toBe(false);
    const bad = validatePartner({ subjects: ["ok"], goals: "x".repeat(501), availability: ["xyz"], mode: "online", level: "" });
    expect(bad.ok).toBe(false);
  });
});
