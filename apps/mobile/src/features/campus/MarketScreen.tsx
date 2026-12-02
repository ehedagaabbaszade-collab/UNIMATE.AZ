import { useI18n } from "@unimate/i18n/react";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, Badge, Button, Card, EmptyState, Input, PillRow, PressableScale, Screen, ScreenHeader, SearchField, Skeleton } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { spacing } from "../../theme/tokens";
import { parsePriceFilter } from "./forms";
import { useSignedUrls } from "./hooks";
import { LISTING_CATEGORIES, formatPrice, listingList, type Listing, type ListingCategory } from "./social-api";

/** Compact listing row: first photo (signed URL), title, price, university; `footer` holds the owner actions. */
export function ListingCard({ l, photo, onOpen, footer }: { l: Listing; photo: string | undefined; onOpen: () => void; footer?: React.ReactNode }) {
  const { t } = useI18n();
  const { theme } = useTheme();
  return (
    <Card>
      <PressableScale onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${l.title}, ${formatPrice(l.price)}`} style={{ flexDirection: "row", gap: spacing.md, alignItems: "center" }}>
        {photo ? (
          <Image source={{ uri: photo }} accessibilityIgnoresInvertColors style={{ width: 84, height: 84, borderRadius: 12, backgroundColor: theme.border }} />
        ) : (
          <View style={{ width: 84, height: 84, borderRadius: 12, backgroundColor: theme.primarySoft, alignItems: "center", justifyContent: "center" }}>
            <Icon name="camera" color={theme.textMuted} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <AppText variant="heading" numberOfLines={2}>
            {l.title}
          </AppText>
          <AppText style={{ color: theme.active, fontWeight: "700" }}>{formatPrice(l.price)}</AppText>
          {l.university_name ? (
            <AppText variant="caption" muted numberOfLines={1}>
              {l.university_name}
            </AppText>
          ) : null}
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {l.status === "sold" ? <Badge tone="success">{t("campus.market.soldBadge")}</Badge> : null}
            {l.status === "hidden" ? <Badge tone="warning">{t("campus.market.status.hidden")}</Badge> : null}
          </View>
        </View>
      </PressableScale>
      {footer}
    </Card>
  );
}

export function MarketScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { supabase: sb } = useUser();
  const { theme } = useTheme();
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
  const first = useAsync(() => listingList(sb, filters), [sb, dq, category, min.value, max.value], !bad);
  const [extra, setExtra] = useState<Listing[]>([]);
  const [lastLen, setLastLen] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  useEffect(() => {
    setExtra([]);
    setLastLen(first.data?.length ?? 0);
  }, [first.data]);
  const all = [...(first.data ?? []), ...extra];
  const photos = useSignedUrls(sb, all.flatMap((l) => (l.photos[0] ? [l.photos[0]] : [])));
  async function more() {
    const last = all[all.length - 1];
    if (!last) return;
    setMoreBusy(true);
    try {
      const rows = await listingList(sb, filters, last.created_at);
      setExtra((prev) => [...prev, ...rows.filter((r) => !all.some((a) => a.id === r.id))]);
      setLastLen(rows.length);
    } catch {
      /* the button stays; the user can retry */
    } finally {
      setMoreBusy(false);
    }
  }
  return (
    <Screen>
      <ScreenHeader title={t("campus.market.title")} />
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button small title={t("campus.market.sell")} icon={<Icon name="add" size="sm" />} onPress={() => router.push("/campus/market/edit")} />
        <Button small variant="secondary" title={t("campus.market.mine")} onPress={() => router.push("/campus/market/mine")} />
      </View>
      <SearchField label={t("campus.market.searchLabel")} placeholder={t("campus.market.searchPlaceholder")} value={q} onChangeText={setQ} returnKeyType="search" autoCorrect={false} />
      <PillRow role="radiogroup" label={t("campus.market.categoryLabel")} value={category} onChange={setCategory} options={[{ value: "", label: t("campus.market.all") }, ...LISTING_CATEGORIES.map((c) => ({ value: c, label: t(`campus.market.category.${c}`) }))]} />
      <View style={{ flexDirection: "row", gap: spacing.md }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Input label={t("campus.market.priceMin")} value={minRaw} onChangeText={setMinRaw} keyboardType="decimal-pad" maxLength={9} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Input label={t("campus.market.priceMax")} value={maxRaw} onChangeText={setMaxRaw} keyboardType="decimal-pad" maxLength={9} />
        </View>
      </View>
      {bad ? (
        <AppText variant="caption" style={{ color: theme.danger }} accessibilityRole="alert">
          {t("campus.market.priceRangeBad")}
        </AppText>
      ) : first.loading && !first.data ? (
        <View style={{ gap: spacing.md }}>
          <Skeleton height={110} />
          <Skeleton height={110} />
        </View>
      ) : first.error && !first.data ? (
        <LoadError onRetry={first.reload} />
      ) : all.length === 0 ? (
        <EmptyState title={t("campus.market.empty")} description={t("campus.market.emptyBody")} />
      ) : (
        <View style={{ gap: spacing.md }}>
          {all.map((l) => (
            <ListingCard key={l.id} l={l} photo={l.photos[0] ? photos[l.photos[0]] : undefined} onOpen={() => router.push(`/campus/market/${l.id}`)} />
          ))}
          {lastLen >= 30 ? <Button title={t("campus.loadMore")} variant="secondary" loading={moreBusy} onPress={() => void more()} /> : null}
        </View>
      )}
    </Screen>
  );
}
