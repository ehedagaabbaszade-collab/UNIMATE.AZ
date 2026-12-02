"use client";

import { useI18n } from "@unimate/i18n/react";
import { Avatar, Badge, Button, Card, Dialog, EmptyState, ErrorState, Icon, Input, Skeleton, Textarea, useToast } from "@unimate/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useUser } from "@/components/user";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useAsync } from "@/lib/use-async";
import { validateListing, parsePriceFilter } from "./forms";
import { useSignedUrls, useStartChat } from "./hooks";
import { reencodeJpeg } from "./image";
import { Chips, ReportDialog, RichText, useCampusError } from "./parts";
import {
  LISTING_CATEGORIES,
  LISTING_CONDITIONS,
  LISTING_MAX_PHOTOS,
  formatPrice,
  listingCreate,
  listingGet,
  listingList,
  listingMy,
  listingSetState,
  listingUpdate,
  uploadListingPhoto,
  type Listing,
  type ListingCategory,
} from "./social-api";

const sb = () => getBrowserClient();

function ListingCard({ l, photo, footer }: { l: Listing; photo: string | undefined; footer?: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <Card>
      <div className="stack">
        <Link href={`/campus/market/${l.id}`} className="row" style={{ alignItems: "center", textDecoration: "none", color: "inherit" }} aria-label={`${l.title}, ${formatPrice(l.price)}`}>
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="market-photo" src={photo} alt="" />
          ) : (
            <span className="market-photo row" style={{ justifyContent: "center" }}>
              <Icon name="camera" size={24} />
            </span>
          )}
          <span className="stack" style={{ gap: 2, minWidth: 0 }}>
            <strong style={{ overflowWrap: "anywhere" }}>{l.title}</strong>
            <strong style={{ color: "var(--primary)" }}>{formatPrice(l.price)}</strong>
            {l.university_name ? <span className="um-muted">{l.university_name}</span> : null}
            <span className="row">
              {l.status === "sold" ? <Badge tone="success">{t("campus.market.soldBadge")}</Badge> : null}
              {l.status === "hidden" ? <Badge tone="warning">{t("campus.market.status.hidden")}</Badge> : null}
            </span>
          </span>
        </Link>
        {footer}
      </div>
    </Card>
  );
}

const catOptions = (t: (k: string) => string) => LISTING_CATEGORIES.map((c) => ({ value: c as string, label: t(`campus.market.category.${c}`) }));
const tStr = (t: unknown) => t as (k: string) => string;

// ------------------------------------------------------------------ browse
export function MarketPage() {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [category, setCategory] = useState<ListingCategory | "">("");
  const [minRaw, setMinRaw] = useState("");
  const [maxRaw, setMaxRaw] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDq(q), 300);
    return () => clearTimeout(id);
  }, [q]);
  const min = parsePriceFilter(minRaw);
  const max = parsePriceFilter(maxRaw);
  const bad = min.bad || max.bad || (min.value != null && max.value != null && min.value > max.value);
  const filters = { q: dq, category, min: min.value, max: max.value };
  const first = useAsync(() => listingList(sb(), filters), [dq, category, min.value, max.value], !bad);
  const [extra, setExtra] = useState<Listing[]>([]);
  const [lastLen, setLastLen] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  useEffect(() => {
    setExtra([]);
    setLastLen(first.data?.length ?? 0);
  }, [first.data]);
  const all = [...(first.data ?? []), ...extra];
  const photos = useSignedUrls(sb(), all.flatMap((l) => (l.photos[0] ? [l.photos[0]] : [])));
  async function more() {
    const last = all[all.length - 1];
    if (!last) return;
    setMoreBusy(true);
    try {
      const rows = await listingList(sb(), filters, last.created_at);
      setExtra((prev) => [...prev, ...rows.filter((r) => !all.some((a) => a.id === r.id))]);
      setLastLen(rows.length);
    } catch {
      /* the button stays; the user can retry */
    } finally {
      setMoreBusy(false);
    }
  }
  return (
    <div className="stack-lg">
      <div className="page-head">
        <p>
          <Link href="/campus">← {t("campus.title")}</Link>
        </p>
        <div className="row row--between">
          <h1>{t("campus.market.title")}</h1>
          <span className="row">
            <Link className="um-btn um-btn--primary um-btn--sm" href="/campus/market/new">
              <Icon name="add" size={16} /> {t("campus.market.sell")}
            </Link>
            <Link className="um-btn um-btn--secondary um-btn--sm" href="/campus/market/mine">
              {t("campus.market.mine")}
            </Link>
          </span>
        </div>
      </div>
      <Input label={t("campus.market.searchLabel")} type="search" placeholder={t("campus.market.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} />
      <Chips label={t("campus.market.categoryLabel")} value={category as string} onChange={(v) => setCategory(v as ListingCategory | "")} options={[{ value: "", label: t("campus.market.all") }, ...catOptions(tStr(t))]} />
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div style={{ flex: "1 1 120px", minWidth: 0 }}>
          <Input label={t("campus.market.priceMin")} inputMode="decimal" value={minRaw} maxLength={9} onChange={(e) => setMinRaw(e.target.value)} />
        </div>
        <div style={{ flex: "1 1 120px", minWidth: 0 }}>
          <Input label={t("campus.market.priceMax")} inputMode="decimal" value={maxRaw} maxLength={9} onChange={(e) => setMaxRaw(e.target.value)} />
        </div>
      </div>
      {bad ? (
        <p role="alert" style={{ color: "var(--danger)" }}>
          {t("campus.market.priceRangeBad")}
        </p>
      ) : first.loading && !first.data ? (
        <div className="stack">
          <Skeleton height={110} />
          <Skeleton height={110} />
        </div>
      ) : first.error && !first.data ? (
        <ErrorState title={t("campus.loadFailed")} action={<Button onClick={first.reload}>{t("common.retry")}</Button>} />
      ) : all.length === 0 ? (
        <EmptyState title={t("campus.market.empty")} description={t("campus.market.emptyBody")} />
      ) : (
        <div className="grid-auto">
          {all.map((l) => (
            <ListingCard key={l.id} l={l} photo={l.photos[0] ? photos[l.photos[0]] : undefined} />
          ))}
          {lastLen >= 30 ? (
            <div className="row">
              <Button variant="secondary" loading={moreBusy} onClick={() => void more()}>
                {t("campus.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ detail
export function ListingPage({ id }: { id: string }) {
  const { t } = useI18n();
  const user = useUser();
  const onError = useCampusError();
  const res = useAsync(() => listingGet(sb(), id), [id]);
  const l = res.data;
  const urls = useSignedUrls(sb(), l?.photos ?? []);
  const chat = useStartChat(sb(), onError);
  const [report, setReport] = useState(false);
  const back = (
    <p>
      <Link href="/campus/market">← {t("campus.market.title")}</Link>
    </p>
  );
  const missing = !!res.error && /not available/i.test(res.error);
  if (res.loading && !l)
    return (
      <div className="stack-lg">
        {back}
        <Skeleton height={260} />
        <Skeleton height={60} />
      </div>
    );
  if (missing || (!res.loading && !l && !res.error))
    return (
      <div className="stack-lg">
        {back}
        <EmptyState title={t("campus.market.unavailable")} />
      </div>
    );
  if (res.error && !l)
    return (
      <div className="stack-lg">
        {back}
        <ErrorState title={t("campus.loadFailed")} action={<Button onClick={res.reload}>{t("common.retry")}</Button>} />
      </div>
    );
  if (!l) return null;
  return (
    <div className="stack-lg">
      {back}
      {l.photos.length === 0 ? (
        <Card>
          <div className="row" style={{ justifyContent: "center" }}>
            <Icon name="camera" size={24} /> <span className="um-muted">{t("campus.market.noPhoto")}</span>
          </div>
        </Card>
      ) : (
        <div className="market-gallery" role="group" aria-label={t("campus.market.form.photos")}>
          {l.photos.map((p, i) =>
            urls[p] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={p} src={urls[p]} alt={t("campus.market.form.photoN", { n: i + 1 })} />
            ) : (
              <Skeleton key={p} height={260} width={320} />
            ),
          )}
        </div>
      )}
      <Card>
        <div className="stack">
          <h1 style={{ margin: 0, overflowWrap: "anywhere" }}>{l.title}</h1>
          <h2 style={{ margin: 0, color: "var(--primary)" }}>{formatPrice(l.price)}</h2>
          <div className="row">
            <Badge tone="info">{t(`campus.market.category.${l.category}`)}</Badge>
            {l.condition ? <Badge>{t(`campus.market.condition.${l.condition}`)}</Badge> : null}
            {l.status === "sold" ? <Badge tone="success">{t("campus.market.soldBadge")}</Badge> : null}
            {l.status === "hidden" ? <Badge tone="warning">{t("campus.market.status.hidden")}</Badge> : null}
          </div>
          {l.status === "sold" ? <p className="um-muted">{t("campus.market.soldNote")}</p> : null}
          {l.description ? <RichText text={l.description} /> : null}
          {l.university_name ? <p className="um-muted">{l.university_name}</p> : null}
        </div>
      </Card>
      <Card>
        <div className="stack">
          <Link href={`/campus/user/${l.seller_id}`} className="row" aria-label={`${t("campus.market.seller")}: ${l.seller_name ?? ""}`}>
            <Avatar name={l.seller_name ?? "?"} src={l.seller_avatar_url} size={40} />
            <span className="stack" style={{ gap: 0 }}>
              <span className="um-muted">{t("campus.market.seller")}</span>
              <strong>{l.seller_name ?? t("campus.post.anonymousAuthor")}</strong>
            </span>
          </Link>
          {l.seller_id === user.id ? (
            <>
              <p className="um-muted">{t("campus.market.ownListing")}</p>
              <div className="row">
                <Link className="um-btn um-btn--secondary um-btn--sm" href={`/campus/market/${l.id}/edit`}>
                  {t("campus.market.edit")}
                </Link>
              </div>
            </>
          ) : (
            <div className="row">
              {l.status === "active" ? (
                <Button loading={chat.busy} onClick={() => void chat.start(l.seller_id, l.id)}>
                  {t("campus.market.contactSeller")}
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => setReport(true)}>
                {t("campus.market.report")}
              </Button>
            </div>
          )}
        </div>
      </Card>
      {report ? <ReportDialog target="listing" id={l.id} onClose={() => setReport(false)} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ my listings
export function MyListingsPage() {
  const { t } = useI18n();
  const { toast } = useToast();
  const onError = useCampusError();
  const list = useAsync(() => listingMy(sb()), []);
  const rows = list.data ?? [];
  const photos = useSignedUrls(sb(), rows.flatMap((l) => (l.photos[0] ? [l.photos[0]] : [])));
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Listing | null>(null);
  async function run(l: Listing, action: "mark_sold" | "reactivate" | "delete", done: string) {
    setBusy(l.id);
    try {
      await listingSetState(sb(), l.id, action);
      toast(done, "success");
      list.reload();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="stack-lg">
      <div className="page-head">
        <p>
          <Link href="/campus/market">← {t("campus.market.title")}</Link>
        </p>
        <div className="row row--between">
          <h1>{t("campus.market.mine")}</h1>
          <Link className="um-btn um-btn--primary um-btn--sm" href="/campus/market/new">
            <Icon name="add" size={16} /> {t("campus.market.sell")}
          </Link>
        </div>
      </div>
      {list.loading && !list.data ? (
        <div className="stack">
          <Skeleton height={130} />
          <Skeleton height={130} />
        </div>
      ) : list.error && !list.data ? (
        <ErrorState title={t("campus.loadFailed")} action={<Button onClick={list.reload}>{t("common.retry")}</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("campus.market.mineEmpty")} description={t("campus.market.mineEmptyBody")} />
      ) : (
        <div className="grid-auto">
          {rows.map((l) => (
            <ListingCard
              key={l.id}
              l={l}
              photo={l.photos[0] ? photos[l.photos[0]] : undefined}
              footer={
                <div className="row">
                  <Link className="um-btn um-btn--secondary um-btn--sm" href={`/campus/market/${l.id}/edit`}>
                    {t("campus.market.edit")}
                  </Link>
                  {l.status === "active" ? (
                    <Button size="sm" variant="secondary" loading={busy === l.id} onClick={() => void run(l, "mark_sold", t("campus.market.updated"))}>
                      {t("campus.market.markSold")}
                    </Button>
                  ) : null}
                  {l.status === "sold" ? (
                    <Button size="sm" variant="secondary" loading={busy === l.id} onClick={() => void run(l, "reactivate", t("campus.market.updated"))}>
                      {t("campus.market.reactivate")}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(l)}>
                    {t("campus.market.delete")}
                  </Button>
                </div>
              }
            />
          ))}
        </div>
      )}
      {confirm ? (
        <Dialog
          open
          title={t("campus.market.deleteTitle")}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const l = confirm;
                  setConfirm(null);
                  void run(l, "delete", t("campus.market.deleted"));
                }}
              >
                {t("campus.market.delete")}
              </Button>
            </>
          }
        >
          <p>{t("campus.market.deleteBody")}</p>
        </Dialog>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ create / edit
/** Create (no `id`) or edit (own listing) form. Photos are re-encoded to JPEG (EXIF/GPS dropped) and uploaded at once; the listing stores only their paths. */
export function ListingFormPage({ id }: { id: string | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const { toast } = useToast();
  const onError = useCampusError();
  const user = useUser();
  const existing = useAsync(() => listingGet(sb(), id!), [id], !!id);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priceRaw, setPriceRaw] = useState("");
  const [category, setCategory] = useState<string>("books");
  const [condition, setCondition] = useState<string>("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const urls = useSignedUrls(sb(), photos);
  const l = existing.data;
  useEffect(() => {
    if (!l) return;
    setTitle(l.title);
    setDescription(l.description);
    setPriceRaw(String(l.price).replace(".", ","));
    setCategory(l.category);
    setCondition(l.condition ?? "");
    setPhotos(l.photos);
  }, [l]);

  async function addPhotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const added: string[] = [];
      for (const f of Array.from(files).slice(0, LISTING_MAX_PHOTOS - photos.length)) {
        added.push(await uploadListingPhoto(sb(), user.id, await reencodeJpeg(f), crypto.randomUUID()));
      }
      setPhotos((p) => [...p, ...added].slice(0, LISTING_MAX_PHOTOS));
    } catch {
      toast(t("campus.market.form.uploadFailed"), "error");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  async function submit() {
    const r = validateListing({ title, description, price: priceRaw, category, condition, photos });
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      if (id) await listingUpdate(sb(), id, r.value);
      else await listingCreate(sb(), r.value);
      toast(t(id ? "campus.market.updated" : "campus.market.form.published"), "success");
      router.replace("/campus/market/mine");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  const tk = t as (k: string) => string; // the keys come from forms.ts (campus.market.form.err.*)
  const err = (f: string) => (errors[f] ? tk(errors[f]) : undefined);
  const missing = !!id && !!existing.error && /not available/i.test(existing.error);
  const back = (
    <p>
      <Link href="/campus/market/mine">← {t("campus.market.mine")}</Link>
    </p>
  );
  return (
    <div className="stack-lg">
      {back}
      <h1>{t(id ? "campus.market.form.editTitle" : "campus.market.form.createTitle")}</h1>
      {id && existing.loading && !l ? (
        <Skeleton height={200} />
      ) : missing ? (
        <EmptyState title={t("campus.market.unavailable")} />
      ) : id && existing.error && !l ? (
        <ErrorState title={t("campus.loadFailed")} action={<Button onClick={existing.reload}>{t("common.retry")}</Button>} />
      ) : (
        <Card>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Input label={t("campus.market.form.title")} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} {...(err("title") ? { error: err("title") } : {})} />
            <Textarea label={t("campus.market.form.description")} value={description} maxLength={4000} rows={5} onChange={(e) => setDescription(e.target.value)} {...(err("description") ? { error: err("description") } : {})} />
            <Input label={t("campus.market.form.price")} inputMode="decimal" value={priceRaw} maxLength={9} onChange={(e) => setPriceRaw(e.target.value)} {...(err("price") ? { error: err("price") } : {})} />
            <strong>{t("campus.market.form.category")}</strong>
            <Chips label={t("campus.market.form.category")} value={category} onChange={setCategory} options={catOptions(tStr(t))} />
            {errors.category ? <p style={{ color: "var(--danger)" }}>{tk(errors.category)}</p> : null}
            <strong>{t("campus.market.form.condition")}</strong>
            <Chips label={t("campus.market.form.condition")} value={condition} onChange={setCondition} options={[{ value: "", label: t("campus.market.form.conditionNone") }, ...LISTING_CONDITIONS.map((c) => ({ value: c as string, label: t(`campus.market.condition.${c}`) }))]} />
            <strong>{t("campus.market.form.photos")}</strong>
            <div className="row">
              {photos.map((p, i) => (
                <div key={p} className="stack" style={{ gap: 4, alignItems: "center" }}>
                  {urls[p] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="market-photo" src={urls[p]} alt={t("campus.market.form.photoN", { n: i + 1 })} />
                  ) : (
                    <Skeleton height={84} width={84} />
                  )}
                  <Button type="button" size="sm" variant="ghost" aria-label={`${t("campus.market.form.removePhoto")}: ${t("campus.market.form.photoN", { n: i + 1 })}`} onClick={() => setPhotos((all) => all.filter((x) => x !== p))}>
                    <Icon name="close" size={14} />
                  </Button>
                </div>
              ))}
            </div>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => void addPhotos(e.target.files)} aria-label={t("campus.market.form.addPhoto")} />
            <div className="row">
              <Button type="button" variant="secondary" loading={uploading} disabled={photos.length >= LISTING_MAX_PHOTOS} onClick={() => fileRef.current?.click()}>
                <Icon name="camera" size={16} /> {t("campus.market.form.addPhoto")}
              </Button>
            </div>
            <p className={errors.photos ? undefined : "um-muted"} style={errors.photos ? { color: "var(--danger)" } : undefined}>
              {err("photos") ?? t("campus.market.form.photosHint")}
            </p>
            <div className="row">
              <Button type="submit" loading={busy} disabled={uploading}>
                {t(id ? "campus.market.form.save" : "campus.market.form.publish")}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
