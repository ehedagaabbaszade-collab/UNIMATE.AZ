import type { SupabaseClient } from "@supabase/supabase-js";
import { ok, rowsOf } from "./api";

/** Data access for direct messages, marketplace, study partner and announcements (migrations 20260101006200 to 20260101006400). */

// ------------------------------------------------------------------ direct messages
export const DM_PAGE = 30;
/** Messages the initiator may send while a request is pending (the server allows 3). */
export const DM_REQUEST_LIMIT = 3;
export interface DmThread {
  thread_id: string;
  other_id: string;
  other_name: string | null;
  other_username: string | null;
  other_avatar_url: string | null;
  status: "request" | "accepted" | "declined";
  is_initiator: boolean;
  muted: boolean;
  listing_id: string | null;
  last_message: string | null;
  last_message_at: string;
  unread_count: number;
}
export interface DmMessage {
  id: string;
  sender_id: string;
  is_mine: boolean;
  body: string | null;
  created_at: string;
  deleted_at: string | null;
}
export const mapDmThread = (r: Record<string, unknown>): DmThread => ({ ...(r as unknown as DmThread), unread_count: Number(r.unread_count ?? 0) });
export async function dmOpenThread(sb: SupabaseClient, user: string, listing: string | null = null): Promise<string> {
  return ok(await sb.rpc("dm_open_thread", { p_user: user, p_listing: listing })) as string;
}
export async function dmListThreads(sb: SupabaseClient): Promise<DmThread[]> {
  return rowsOf(ok(await sb.rpc("dm_list_threads", { p_limit: 100, p_before: null }))).map(mapDmThread);
}
/** There is no get-thread RPC: the thread header comes from the (at most 100) listed threads. */
export async function dmGetThread(sb: SupabaseClient, id: string): Promise<DmThread | null> {
  return (await dmListThreads(sb)).find((t) => t.thread_id === id) ?? null;
}
/** Newest first, as the server returns it; `before` pages backwards. */
export async function dmListMessages(sb: SupabaseClient, thread: string, before: string | null = null): Promise<DmMessage[]> {
  return rowsOf(ok(await sb.rpc("dm_list_messages", { p_thread: thread, p_limit: DM_PAGE, p_before: before }))) as unknown as DmMessage[];
}
export async function dmSend(sb: SupabaseClient, thread: string, body: string): Promise<void> {
  ok(await sb.rpc("dm_send", { p_thread: thread, p_body: body }));
}
export async function dmRespond(sb: SupabaseClient, thread: string, accept: boolean): Promise<void> {
  ok(await sb.rpc("dm_respond", { p_thread: thread, p_accept: accept }));
}
export async function dmSetMuted(sb: SupabaseClient, thread: string, muted: boolean): Promise<void> {
  ok(await sb.rpc("dm_set_muted", { p_thread: thread, p_muted: muted }));
}
export async function dmMarkRead(sb: SupabaseClient, thread: string): Promise<void> {
  ok(await sb.rpc("dm_mark_read", { p_thread: thread }));
}
export async function dmHideThread(sb: SupabaseClient, thread: string): Promise<void> {
  ok(await sb.rpc("dm_hide_thread", { p_thread: thread }));
}
export async function dmDeleteMessage(sb: SupabaseClient, id: string): Promise<void> {
  ok(await sb.rpc("dm_delete_message", { p_id: id }));
}
export async function dmUnreadTotal(sb: SupabaseClient): Promise<number> {
  return Number(ok(await sb.rpc("dm_unread_total")) ?? 0);
}
/** Merges message pages by id (incoming wins, so a deletion shows up) into one oldest-first list. */
export function mergeMessages(prev: readonly DmMessage[], incoming: readonly DmMessage[]): DmMessage[] {
  const byId = new Map<string, DmMessage>();
  for (const m of prev) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1));
}

// ------------------------------------------------------------------ marketplace
export const LISTING_CATEGORIES = ["books", "electronics", "notes", "furniture", "clothing", "tickets", "services", "other"] as const;
export type ListingCategory = (typeof LISTING_CATEGORIES)[number];
export const LISTING_CONDITIONS = ["new", "like_new", "good", "fair"] as const;
export type ListingCondition = (typeof LISTING_CONDITIONS)[number];
export const LISTING_MAX_PHOTOS = 6;
export interface Listing {
  id: string;
  seller_id: string;
  seller_name: string | null;
  seller_avatar_url: string | null;
  university_name: string | null;
  title: string;
  description: string;
  price: number;
  currency: string;
  category: ListingCategory;
  condition: ListingCondition | null;
  photos: string[];
  status: "active" | "sold" | "removed" | "hidden";
  created_at: string;
  sold_at: string | null;
}
export const mapListing = (r: Record<string, unknown>): Listing => ({ ...(r as unknown as Listing), price: Number(r.price ?? 0), photos: Array.isArray(r.photos) ? (r.photos as string[]) : [] });
/** "12,50 ₼" (manat sign, comma decimals; the marketplace is AZN-only). */
export const formatPrice = (price: number): string => `${price.toFixed(2).replace(".", ",")} ₼`;
export interface ListingFilters {
  q: string;
  category: ListingCategory | "";
  min: number | null;
  max: number | null;
}
export async function listingList(sb: SupabaseClient, f: ListingFilters, before: string | null = null): Promise<Listing[]> {
  return rowsOf(ok(await sb.rpc("listing_list", { p_query: f.q.trim() || null, p_category: f.category || null, p_university: null, p_min: f.min, p_max: f.max, p_limit: 30, p_before: before }))).map(mapListing);
}
export async function listingGet(sb: SupabaseClient, id: string): Promise<Listing | null> {
  const r = rowsOf(ok(await sb.rpc("listing_get", { p_id: id })))[0];
  return r ? mapListing(r) : null;
}
export async function listingMy(sb: SupabaseClient): Promise<Listing[]> {
  return rowsOf(ok(await sb.rpc("listing_my"))).map(mapListing).filter((l) => l.status !== "removed");
}
export interface ListingInput {
  title: string;
  description: string;
  price: number;
  category: ListingCategory;
  condition: ListingCondition | null;
  photos: string[];
}
export async function listingCreate(sb: SupabaseClient, l: ListingInput): Promise<string> {
  return ok(await sb.rpc("listing_create", { p_title: l.title, p_description: l.description, p_price: l.price, p_category: l.category, p_condition: l.condition, p_photos: l.photos })) as string;
}
export async function listingUpdate(sb: SupabaseClient, id: string, l: ListingInput): Promise<void> {
  ok(await sb.rpc("listing_update", { p_id: id, p_title: l.title, p_description: l.description, p_price: l.price, p_category: l.category, p_condition: l.condition, p_photos: l.photos }));
}
export async function listingSetState(sb: SupabaseClient, id: string, action: "mark_sold" | "reactivate" | "delete"): Promise<void> {
  ok(await sb.rpc(`listing_${action}`, { p_id: id }));
}
const LISTING_BUCKET = "listing-photos";
/** Uploads a picked image to `<uid>/<uuid>.jpg` and returns the path. The picker re-encodes at quality 0.7, which is what drops EXIF. */
export async function uploadListingPhoto(sb: SupabaseClient, uid: string, bytes: ArrayBuffer, uuid: string): Promise<string> {
  const path = `${uid}/${uuid}.jpg`;
  const up = await sb.storage.from(LISTING_BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (up.error) throw new Error(up.error.message);
  return path;
}
/** Batch signed URLs (1 h) for the private bucket; paths that could not be signed are absent from the map. */
export async function signListingPhotos(sb: SupabaseClient, paths: readonly string[]): Promise<Record<string, string>> {
  const uniq = [...new Set(paths)];
  if (uniq.length === 0) return {};
  const res = await sb.storage.from(LISTING_BUCKET).createSignedUrls(uniq, 3600);
  if (res.error) throw new Error(res.error.message);
  const out: Record<string, string> = {};
  for (const r of res.data ?? []) if (r.path && r.signedUrl) out[r.path] = r.signedUrl;
  return out;
}

// ------------------------------------------------------------------ study partner
export const PARTNER_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type PartnerDay = (typeof PARTNER_DAYS)[number];
export const PARTNER_MODES = ["online", "in_person", "both"] as const;
export type PartnerMode = (typeof PARTNER_MODES)[number];
export const PARTNER_LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type PartnerLevel = (typeof PARTNER_LEVELS)[number];
export interface PartnerProfile {
  active: boolean;
  subjects: string[];
  goals: string;
  availability: PartnerDay[];
  mode: PartnerMode;
  level: PartnerLevel | null;
}
export interface PartnerMatch {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
  university_name: string | null;
  major_name: string | null;
  shared_subjects: string[];
  score: number;
}
export const mapPartnerMatch = (r: Record<string, unknown>): PartnerMatch => ({ ...(r as unknown as PartnerMatch), shared_subjects: Array.isArray(r.shared_subjects) ? (r.shared_subjects as string[]) : [], score: Number(r.score ?? 0) });
/** The score is never shown as a number; three tiers (3 points per shared subject plus up to 5 bonus points). */
export function matchTier(score: number): "high" | "good" | "possible" {
  return score >= 9 ? "high" : score >= 5 ? "good" : "possible";
}
export async function spGetMine(sb: SupabaseClient): Promise<PartnerProfile | null> {
  const r = rowsOf(ok(await sb.rpc("sp_get_mine")))[0];
  return r ? { ...(r as unknown as PartnerProfile), subjects: (r.subjects as string[]) ?? [], availability: (r.availability as PartnerDay[]) ?? [] } : null;
}
export async function spUpsert(sb: SupabaseClient, p: Omit<PartnerProfile, "active">): Promise<void> {
  ok(await sb.rpc("sp_upsert_profile", { p_subjects: p.subjects, p_goals: p.goals, p_availability: p.availability, p_mode: p.mode, p_level: p.level }));
}
export async function spSetActive(sb: SupabaseClient, active: boolean): Promise<void> {
  ok(await sb.rpc("sp_set_active", { p_active: active }));
}
export async function spMatches(sb: SupabaseClient): Promise<PartnerMatch[]> {
  return rowsOf(ok(await sb.rpc("sp_matches", { p_limit: 20 }))).map(mapPartnerMatch);
}

// ------------------------------------------------------------------ announcements
export async function postSetAnnouncement(sb: SupabaseClient, post: string, on: boolean, days = 7): Promise<void> {
  ok(await sb.rpc("post_set_announcement", { p_post: post, p_on: on, p_pin_days: days }));
}
/** A pinned announcement is only highlighted while its pin has not expired. */
export const isPinnedAnnouncement = (p: { is_announcement?: boolean | undefined; pinned_until?: string | null | undefined }, now = Date.now()): boolean =>
  !!p.is_announcement && (!p.pinned_until || Date.parse(p.pinned_until) > now);
