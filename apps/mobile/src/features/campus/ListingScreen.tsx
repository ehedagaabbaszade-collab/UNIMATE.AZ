import { useI18n } from "@unimate/i18n/react";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Image, ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, Badge, Button, Card, EmptyState, PressableScale, Screen, ScreenHeader, Skeleton } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { spacing } from "../../theme/tokens";
import { useSignedUrls, useStartChat } from "./hooks";
import { Avatar, ReportDialog, RichText, useCampusError } from "./parts";
import { formatPrice, listingGet } from "./social-api";

const HEIGHT = 260;

export function ListingScreen({ id }: { id: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const { theme } = useTheme();
  const onError = useCampusError();
  const { supabase: sb, user } = useUser();
  const res = useAsync(() => listingGet(sb, id), [sb, id]);
  const l = res.data;
  const urls = useSignedUrls(sb, l?.photos ?? []);
  const chat = useStartChat(sb, onError);
  const [w, setW] = useState(0);
  const [page, setPage] = useState(0);
  const [report, setReport] = useState(false);
  const onLayout = (e: LayoutChangeEvent) => setW(Math.round(e.nativeEvent.layout.width));
  const onPage = (e: NativeSyntheticEvent<NativeScrollEvent>) => w > 0 && setPage(Math.round(e.nativeEvent.contentOffset.x / w));
  const missing = !!res.error && /not available/i.test(res.error);
  return (
    <Screen>
      <ScreenHeader title={l?.title ?? t("campus.market.title")} />
      {res.loading && !l ? (
        <View style={{ gap: spacing.md }}>
          <Skeleton height={HEIGHT} />
          <Skeleton height={60} />
        </View>
      ) : missing || (!res.loading && !l && !res.error) ? (
        <EmptyState title={t("campus.market.unavailable")} />
      ) : res.error && !l ? (
        <LoadError onRetry={res.reload} />
      ) : l ? (
        <>
          <View onLayout={onLayout} style={{ borderRadius: 16, overflow: "hidden", backgroundColor: theme.primarySoft, height: HEIGHT }}>
            {l.photos.length === 0 || w === 0 ? (
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 6 }}>
                <Icon name="camera" color={theme.textMuted} />
                <AppText variant="caption" muted>
                  {t("campus.market.noPhoto")}
                </AppText>
              </View>
            ) : (
              <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} onMomentumScrollEnd={onPage} accessibilityLabel={t("campus.market.form.photos")}>
                {l.photos.map((p, i) => (
                  <View key={p} style={{ width: w, height: HEIGHT, alignItems: "center", justifyContent: "center" }}>
                    {urls[p] ? <Image source={{ uri: urls[p] }} resizeMode="cover" accessibilityIgnoresInvertColors accessibilityLabel={t("campus.market.form.photoN", { n: i + 1 })} style={{ width: w, height: HEIGHT }} /> : <Skeleton height={HEIGHT} />}
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
          {l.photos.length > 1 ? (
            <View accessibilityElementsHidden style={{ flexDirection: "row", gap: 6, justifyContent: "center" }}>
              {l.photos.map((p, i) => (
                <View key={p} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: i === page ? theme.active : theme.border }} />
              ))}
            </View>
          ) : null}
          <Card>
            <AppText variant="title" accessibilityRole="header">
              {l.title}
            </AppText>
            <AppText variant="heading" style={{ color: theme.active }}>
              {formatPrice(l.price)}
            </AppText>
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <Badge tone="info">{t(`campus.market.category.${l.category}`)}</Badge>
              {l.condition ? <Badge tone="neutral">{t(`campus.market.condition.${l.condition}`)}</Badge> : null}
              {l.status === "sold" ? <Badge tone="success">{t("campus.market.soldBadge")}</Badge> : null}
              {l.status === "hidden" ? <Badge tone="warning">{t("campus.market.status.hidden")}</Badge> : null}
            </View>
            {l.status === "sold" ? <AppText muted>{t("campus.market.soldNote")}</AppText> : null}
            {l.description ? <RichText text={l.description} /> : null}
            {l.university_name ? (
              <AppText variant="caption" muted>
                {l.university_name}
              </AppText>
            ) : null}
          </Card>
          <Card>
            <PressableScale onPress={() => router.push(`/campus/user/${l.seller_id}`)} accessibilityRole="link" accessibilityLabel={`${t("campus.market.seller")}: ${l.seller_name ?? ""}`} style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: 48 }}>
              <Avatar uri={l.seller_avatar_url} name={l.seller_name ?? "?"} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="caption" muted>
                  {t("campus.market.seller")}
                </AppText>
                <AppText style={{ fontWeight: "600" }} numberOfLines={1}>
                  {l.seller_name ?? t("campus.post.anonymousAuthor")}
                </AppText>
              </View>
            </PressableScale>
            {l.seller_id === user.id ? (
              <>
                <AppText muted>{t("campus.market.ownListing")}</AppText>
                <Button variant="secondary" title={t("campus.market.edit")} onPress={() => router.push({ pathname: "/campus/market/edit", params: { id: l.id } })} />
              </>
            ) : (
              <>
                {l.status === "active" ? <Button title={t("campus.market.contactSeller")} loading={chat.busy} onPress={() => void chat.start(l.seller_id, l.id)} /> : null}
                <Button variant="ghost" title={t("campus.market.report")} onPress={() => setReport(true)} />
              </>
            )}
          </Card>
          {report ? <ReportDialog target="listing" id={l.id} onClose={() => setReport(false)} /> : null}
        </>
      ) : null}
    </Screen>
  );
}
