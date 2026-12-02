import { useI18n } from "@unimate/i18n/react";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, Button, Dialog, EmptyState, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { spacing } from "../../theme/tokens";
import { useSignedUrls } from "./hooks";
import { ListingCard } from "./MarketScreen";
import { useCampusError } from "./parts";
import { listingMy, listingSetState, type Listing } from "./social-api";

export function MyListingsScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { toast } = useToast();
  const onError = useCampusError();
  const { supabase: sb } = useUser();
  const list = useAsync(() => listingMy(sb), [sb]);
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else list.reload(); // after returning from the edit form
    }, [list.reload]), // eslint-disable-line react-hooks/exhaustive-deps
  );
  const rows = list.data ?? [];
  const photos = useSignedUrls(sb, rows.flatMap((l) => (l.photos[0] ? [l.photos[0]] : [])));
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Listing | null>(null);
  async function run(l: Listing, action: "mark_sold" | "reactivate" | "delete", done: string) {
    setBusy(l.id);
    try {
      await listingSetState(sb, l.id, action);
      toast(done, "success");
      list.reload();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <Screen>
      <ScreenHeader title={t("campus.market.mine")} />
      <Button small title={t("campus.market.sell")} icon={<Icon name="add" size="sm" />} onPress={() => router.push("/campus/market/edit")} />
      {list.loading && !list.data ? (
        <View style={{ gap: spacing.md }}>
          <Skeleton height={130} />
          <Skeleton height={130} />
        </View>
      ) : list.error && !list.data ? (
        <LoadError onRetry={list.reload} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("campus.market.mineEmpty")} description={t("campus.market.mineEmptyBody")} />
      ) : (
        <View style={{ gap: spacing.md }}>
          {rows.map((l) => (
            <ListingCard
              key={l.id}
              l={l}
              photo={l.photos[0] ? photos[l.photos[0]] : undefined}
              onOpen={() => router.push(`/campus/market/${l.id}`)}
              footer={
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <Button small variant="secondary" title={t("campus.market.edit")} onPress={() => router.push({ pathname: "/campus/market/edit", params: { id: l.id } })} />
                  {l.status === "active" ? <Button small variant="secondary" title={t("campus.market.markSold")} loading={busy === l.id} onPress={() => void run(l, "mark_sold", t("campus.market.updated"))} /> : null}
                  {l.status === "sold" ? <Button small variant="secondary" title={t("campus.market.reactivate")} loading={busy === l.id} onPress={() => void run(l, "reactivate", t("campus.market.updated"))} /> : null}
                  <Button small variant="ghost" title={t("campus.market.delete")} onPress={() => setConfirm(l)} />
                </View>
              }
            />
          ))}
        </View>
      )}
      {confirm ? (
        <Dialog
          open
          title={t("campus.market.deleteTitle")}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <Button
                variant="danger"
                title={t("campus.market.delete")}
                onPress={() => {
                  const l = confirm;
                  setConfirm(null);
                  void run(l, "delete", t("campus.market.deleted"));
                }}
              />
              <Button variant="ghost" title={t("common.cancel")} onPress={() => setConfirm(null)} />
            </>
          }
        >
          <AppText>{t("campus.market.deleteBody")}</AppText>
        </Dialog>
      ) : null}
    </Screen>
  );
}
