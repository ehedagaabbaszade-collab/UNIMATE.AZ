import { useI18n } from "@unimate/i18n/react";
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, Button, Card, EmptyState, Input, PressableScale, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { spacing } from "../../theme/tokens";
import { validateListing } from "./forms";
import { useSignedUrls } from "./hooks";
import { Chips, useCampusError } from "./parts";
import { LISTING_CATEGORIES, LISTING_CONDITIONS, LISTING_MAX_PHOTOS, listingCreate, listingGet, listingUpdate, uploadListingPhoto } from "./social-api";

/** Create (no `id`) or edit (own listing) form. Photos upload immediately; the listing stores only their paths. */
export function ListingFormScreen({ id }: { id: string | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const { theme } = useTheme();
  const { toast } = useToast();
  const onError = useCampusError();
  const { supabase: sb, user } = useUser();
  const existing = useAsync(() => listingGet(sb, id!), [sb, id], !!id);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priceRaw, setPriceRaw] = useState("");
  const [category, setCategory] = useState<string>("books");
  const [condition, setCondition] = useState<string>("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const urls = useSignedUrls(sb, photos);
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

  async function addPhoto() {
    if (photos.length >= LISTING_MAX_PHOTOS) return;
    setUploading(true);
    try {
      // quality < 1 makes the picker re-encode to JPEG, which also drops EXIF (location) data.
      const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.7 });
      if (res.canceled || !res.assets[0]) return;
      const bytes = await new File(res.assets[0].uri).arrayBuffer();
      const path = await uploadListingPhoto(sb, user.id, bytes, Crypto.randomUUID());
      setPhotos((p) => [...p, path]);
    } catch {
      toast(t("campus.market.form.uploadFailed"), "error");
    } finally {
      setUploading(false);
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
      if (id) await listingUpdate(sb, id, r.value);
      else await listingCreate(sb, r.value);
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
  return (
    <Screen>
      <ScreenHeader title={t(id ? "campus.market.form.editTitle" : "campus.market.form.createTitle")} />
      {id && existing.loading && !l ? (
        <Skeleton height={200} />
      ) : missing ? (
        <EmptyState title={t("campus.market.unavailable")} />
      ) : id && existing.error && !l ? (
        <LoadError onRetry={existing.reload} />
      ) : (
        <Card>
          <Input label={t("campus.market.form.title")} value={title} onChangeText={setTitle} maxLength={120} error={err("title")} />
          <Input label={t("campus.market.form.description")} value={description} onChangeText={setDescription} multiline maxLength={4000} style={{ minHeight: 100, textAlignVertical: "top" }} error={err("description")} />
          <Input label={t("campus.market.form.price")} value={priceRaw} onChangeText={setPriceRaw} keyboardType="decimal-pad" maxLength={9} error={err("price")} />
          <Chips label={t("campus.market.form.category")} value={category} onChange={setCategory} options={LISTING_CATEGORIES.map((c) => ({ value: c as string, label: t(`campus.market.category.${c}`) }))} />
          {errors.category ? <AppText variant="caption" style={{ color: theme.danger }}>{tk(errors.category)}</AppText> : null}
          <AppText variant="label">{t("campus.market.form.condition")}</AppText>
          <Chips label={t("campus.market.form.condition")} value={condition} onChange={setCondition} options={[{ value: "", label: t("campus.market.form.conditionNone") }, ...LISTING_CONDITIONS.map((c) => ({ value: c as string, label: t(`campus.market.condition.${c}`) }))]} />
          <View style={{ gap: spacing.sm }}>
            <AppText variant="label">{t("campus.market.form.photos")}</AppText>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {photos.map((p, i) => (
                <View key={p} style={{ width: 84, height: 84 }}>
                  {urls[p] ? <Image source={{ uri: urls[p] }} accessibilityIgnoresInvertColors accessibilityLabel={t("campus.market.form.photoN", { n: i + 1 })} style={{ width: 84, height: 84, borderRadius: 12, backgroundColor: theme.border }} /> : <Skeleton height={84} width={84} radius={12} />}
                  <PressableScale onPress={() => setPhotos((all) => all.filter((x) => x !== p))} accessibilityRole="button" accessibilityLabel={`${t("campus.market.form.removePhoto")}: ${t("campus.market.form.photoN", { n: i + 1 })}`} hitSlop={8} style={{ position: "absolute", top: -6, right: -6, width: 28, height: 28, borderRadius: 14, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, alignItems: "center", justifyContent: "center" }}>
                    <Icon name="close" size="sm" color={theme.text} />
                  </PressableScale>
                </View>
              ))}
            </View>
            <Button small variant="secondary" title={t("campus.market.form.addPhoto")} icon={<Icon name="camera" size="sm" />} loading={uploading} disabled={photos.length >= LISTING_MAX_PHOTOS} onPress={() => void addPhoto()} />
            <AppText variant="caption" style={errors.photos ? { color: theme.danger } : undefined} muted={!errors.photos}>
              {err("photos") ?? t("campus.market.form.photosHint")}
            </AppText>
          </View>
          <Button title={t(id ? "campus.market.form.save" : "campus.market.form.publish")} loading={busy} disabled={uploading} onPress={() => void submit()} />
        </Card>
      )}
    </Screen>
  );
}
