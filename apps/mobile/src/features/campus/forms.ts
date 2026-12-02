import { z } from "zod";
import { LISTING_CATEGORIES, LISTING_CONDITIONS, LISTING_MAX_PHOTOS, PARTNER_DAYS, PARTNER_LEVELS, PARTNER_MODES, type ListingInput, type PartnerProfile } from "./social-api";

/** Raw form values (strings as typed) -> server-ready values, or the i18n key of each invalid field. */
export type FormResult<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const fail = <T>(prefix: string, error: z.ZodError): FormResult<T> => {
  const errors: Record<string, string> = {};
  for (const i of error.issues) {
    const field = String(i.path[0] ?? "form");
    errors[field] ??= `${prefix}.${field}`;
  }
  return { ok: false, errors };
};

/** "12,50" / "12.5" / "12" -> number; at most two decimals, no sign. */
const price = z
  .string()
  .trim()
  .regex(/^\d{1,6}([.,]\d{1,2})?$/)
  .transform((s) => Number(s.replace(",", ".")))
  .pipe(z.number().min(0).max(100000));

const listingSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().max(4000),
  price,
  category: z.enum(LISTING_CATEGORIES),
  condition: z.union([z.enum(LISTING_CONDITIONS), z.literal("")]).transform((c) => (c === "" ? null : c)),
  photos: z.array(z.string().min(1)).max(LISTING_MAX_PHOTOS),
});
export type ListingFormRaw = { title: string; description: string; price: string; category: string; condition: string; photos: string[] };
export function validateListing(raw: ListingFormRaw): FormResult<ListingInput> {
  const r = listingSchema.safeParse(raw);
  return r.success ? { ok: true, value: { ...r.data, description: r.data.description.trim() } } : fail("campus.market.form.err", r.error);
}

const partnerSchema = z.object({
  subjects: z
    .array(z.string())
    .transform((a) => [...new Set(a.map((s) => s.trim().toLowerCase()).filter(Boolean))])
    .pipe(z.array(z.string().min(2).max(60)).min(1).max(8)),
  goals: z.string().max(500),
  availability: z.array(z.enum(PARTNER_DAYS)),
  mode: z.enum(PARTNER_MODES),
  level: z.union([z.enum(PARTNER_LEVELS), z.literal("")]).transform((l) => (l === "" ? null : l)),
});
export type PartnerFormRaw = { subjects: string[]; goals: string; availability: string[]; mode: string; level: string };
export function validatePartner(raw: PartnerFormRaw): FormResult<Omit<PartnerProfile, "active">> {
  const r = partnerSchema.safeParse(raw);
  return r.success ? { ok: true, value: { ...r.data, goals: r.data.goals.trim() } } : fail("campus.partner.err", r.error);
}

/** A price-range filter box ("", "5", "7,5") -> a number, null when empty, `bad` when not a price. */
export function parsePriceFilter(raw: string): { value: number | null; bad: boolean } {
  const s = raw.trim();
  if (!s) return { value: null, bad: false };
  const r = price.safeParse(s);
  return r.success ? { value: r.data, bad: false } : { value: null, bad: true };
}
