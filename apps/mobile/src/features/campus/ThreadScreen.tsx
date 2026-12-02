import { useI18n } from "@unimate/i18n/react";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useContext, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, TextInput, View } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, Button, Card, Dialog, EmptyState, PressableScale, Screen, ScreenHeader, Skeleton, useToast } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { fontSizes, radii, spacing } from "../../theme/tokens";
import { BlockDialog, ReportDialog, useCampusError } from "./parts";
import { DM_REQUEST_LIMIT, dmDeleteMessage, dmGetThread, dmHideThread, dmListMessages, dmMarkRead, dmRespond, dmSend, dmSetMuted, listingGet, mergeMessages, formatPrice, DM_PAGE, type DmMessage } from "./social-api";

const POLL_MS = 5000;

function Bubble({ m, onLong }: { m: DmMessage; onLong: () => void }) {
  const { t, dateTime } = useI18n();
  const { theme } = useTheme();
  const gone = !!m.deleted_at;
  return (
    <View style={{ alignItems: m.is_mine ? "flex-end" : "flex-start" }}>
      <PressableScale
        onLongPress={gone ? undefined : onLong}
        delayLongPress={350}
        scaleTo={0.99}
        accessibilityRole="button"
        accessibilityLabel={`${gone ? t("campus.dm.deleted") : m.body ?? ""}. ${dateTime(m.created_at)}`}
        accessibilityActions={gone ? [] : [{ name: "longpress", label: t("campus.dm.messageActions") }]}
        onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && onLong()}
        style={{ maxWidth: "85%", paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radii.lg, backgroundColor: m.is_mine ? theme.primarySoft : theme.card, borderWidth: 1, borderColor: theme.border }}
      >
        <AppText muted={gone} style={gone ? { fontStyle: "italic" } : undefined}>
          {gone ? t("campus.dm.deleted") : m.body}
        </AppText>
        <AppText variant="caption" muted style={{ alignSelf: "flex-end" }}>
          {dateTime(m.created_at, { hour: "2-digit", minute: "2-digit" })}
        </AppText>
      </PressableScale>
    </View>
  );
}

export function ThreadScreen({ id }: { id: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const { theme } = useTheme();
  const { toast } = useToast();
  const onError = useCampusError();
  const { supabase: sb } = useUser();
  const headerH = useContext(HeaderHeightContext) ?? 0;
  const info = useAsync(() => dmGetThread(sb, id), [sb, id]);
  const th = info.data;
  const listing = useAsync(() => listingGet(sb, th!.listing_id!), [sb, th?.listing_id], !!th?.listing_id);
  const [msgs, setMsgs] = useState<DmMessage[]>([]);
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [hasOlder, setHasOlder] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState(false);
  const [block, setBlock] = useState(false);
  const [picked, setPicked] = useState<DmMessage | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const listRef = useRef<FlatList<DmMessage>>(null);
  const stick = useRef(true); // keep the view at the newest message until the user loads older ones
  const readUpTo = useRef("");
  const first = useRef(true);
  const statusRef = useRef(th?.status);
  statusRef.current = th?.status;

  const load = useCallback(async () => {
    try {
      const rows = await dmListMessages(sb, id);
      setMsgs((prev) => mergeMessages(prev, rows));
      if (first.current) {
        first.current = false;
        setHasOlder(rows.length >= DM_PAGE);
      }
      setState("ready");
      const newestIncoming = rows.find((r) => !r.is_mine && !r.deleted_at)?.created_at ?? "";
      if (newestIncoming && newestIncoming !== readUpTo.current) {
        readUpTo.current = newestIncoming;
        void dmMarkRead(sb, id).catch(() => undefined);
      }
    } catch {
      setState((s) => (s === "ready" ? s : "error"));
    }
  }, [sb, id]);

  // shortcut: polling, no Realtime yet; switch to Supabase Realtime when enabled
  useFocusEffect(
    useCallback(() => {
      void load();
      void dmMarkRead(sb, id).catch(() => undefined);
      const timer = setInterval(() => {
        void load();
        if (statusRef.current === "request") info.reload(); // the other side may accept or decline
      }, POLL_MS);
      return () => clearInterval(timer);
    }, [load, sb, id]), // eslint-disable-line react-hooks/exhaustive-deps
  );

  const name = th ? (th.other_name ?? th.other_username ?? t("campus.post.anonymousAuthor")) : t("campus.dm.threadTitle");
  const sentByMe = msgs.filter((m) => m.is_mine).length;
  const incomingRequest = th?.status === "request" && !th.is_initiator;
  const pendingOut = th?.status === "request" && th.is_initiator;
  const closed = th?.status === "declined" || (pendingOut && sentByMe >= DM_REQUEST_LIMIT);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await dmSend(sb, id, body);
      setText("");
      stick.current = true;
      await load();
      if (th?.status === "request") info.reload(); // replying to a request accepts it
    } catch (e) {
      onError(e);
    } finally {
      setSending(false);
    }
  }
  async function older() {
    const oldest = msgs[0];
    if (!oldest) return;
    setOlderBusy(true);
    try {
      const rows = await dmListMessages(sb, id, oldest.created_at);
      stick.current = false;
      setMsgs((prev) => mergeMessages(prev, rows));
      setHasOlder(rows.length >= DM_PAGE);
    } catch (e) {
      onError(e);
    } finally {
      setOlderBusy(false);
    }
  }
  const act = async (fn: () => Promise<void>, done?: string, after?: () => void) => {
    try {
      await fn();
      if (done) toast(done, "success");
      after?.();
    } catch (e) {
      onError(e);
    }
  };

  const body =
    state === "loading" || (info.loading && !th) ? (
      <View style={{ gap: spacing.md }}>
        <Skeleton height={48} />
        <Skeleton height={48} width="70%" />
        <Skeleton height={48} />
      </View>
    ) : state === "error" || (info.error && !th) ? (
      <LoadError onRetry={() => { setState("loading"); info.reload(); void load(); }} />
    ) : !th ? (
      <EmptyState title={t("campus.dm.unavailable")} />
    ) : (
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={headerH} style={{ flex: 1, gap: spacing.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <PressableScale onPress={() => router.push(`/campus/user/${th.other_id}`)} accessibilityRole="link" style={{ flex: 1, minHeight: 44, justifyContent: "center" }}>
            <AppText variant="heading" numberOfLines={1}>
              {name}
            </AppText>
          </PressableScale>
          <PressableScale onPress={() => setMenu(true)} accessibilityRole="button" accessibilityLabel={t("campus.dm.menu")} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <Icon name="more" color={theme.text} />
          </PressableScale>
        </View>
        {th.listing_id && listing.data ? (
          <PressableScale onPress={() => router.push(`/campus/market/${th.listing_id}`)} accessibilityRole="link" accessibilityLabel={`${t("campus.dm.listingLabel")}: ${listing.data.title}`}>
            <Card>
              <AppText variant="caption" muted>
                {t("campus.dm.listingLabel")}
              </AppText>
              <AppText numberOfLines={1} style={{ fontWeight: "600" }}>
                {listing.data.title} · {formatPrice(listing.data.price)}
              </AppText>
            </Card>
          </PressableScale>
        ) : null}
        {incomingRequest ? (
          <Card strong>
            <AppText>{t("campus.dm.requestBanner", { name })}</AppText>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Button small title={t("campus.dm.accept")} onPress={() => void act(() => dmRespond(sb, id, true), t("campus.dm.accepted"), info.reload)} />
              <Button small variant="secondary" title={t("campus.dm.decline")} onPress={() => void act(() => dmRespond(sb, id, false), t("campus.dm.declined"), info.reload)} />
            </View>
          </Card>
        ) : null}
        <FlatList
          ref={listRef}
          data={msgs}
          keyExtractor={(m) => m.id}
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.sm }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => stick.current && listRef.current?.scrollToEnd({ animated: false })}
          ListHeaderComponent={hasOlder ? <Button small variant="ghost" title={t("campus.dm.loadOlder")} loading={olderBusy} onPress={() => void older()} /> : undefined}
          ListEmptyComponent={<AppText muted style={{ textAlign: "center", paddingVertical: spacing.xl }}>{t("campus.dm.threadEmpty")}</AppText>}
          renderItem={({ item }) => <Bubble m={item} onLong={() => setPicked(item)} />}
        />
        {pendingOut ? (
          <AppText variant="caption" muted>
            {t("campus.dm.pending", { n: Math.min(sentByMe, DM_REQUEST_LIMIT) })}
          </AppText>
        ) : null}
        {th.status === "declined" ? (
          <AppText variant="caption" muted>
            {t("campus.dm.declinedNote")}
          </AppText>
        ) : null}
        {!closed ? (
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: spacing.sm }}>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={t("campus.dm.placeholder")}
              placeholderTextColor={theme.textMuted}
              accessibilityLabel={t("campus.dm.composerLabel")}
              multiline
              maxLength={4000}
              maxFontSizeMultiplier={1.6}
              style={{ flex: 1, minWidth: 0, maxHeight: 120, minHeight: 48, color: theme.text, fontSize: fontSizes.base, backgroundColor: theme.inputBg, borderColor: theme.border, borderWidth: 1, borderRadius: radii.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}
            />
            <Button small title={t("campus.dm.send")} loading={sending} disabled={!text.trim()} onPress={() => void send()} />
          </View>
        ) : null}
      </KeyboardAvoidingView>
    );

  return (
    <Screen scroll={false}>
      <ScreenHeader title={name} />
      {body}
      {menu && th ? (
        <Dialog
          open
          title={t("campus.dm.menu")}
          onClose={() => setMenu(false)}
          actions={
            <>
              <Button
                variant="secondary"
                title={t(th.muted ? "campus.dm.unmute" : "campus.dm.mute")}
                onPress={() => {
                  setMenu(false);
                  void act(() => dmSetMuted(sb, id, !th.muted), t(th.muted ? "campus.dm.unmuteDone" : "campus.dm.muteDone"), info.reload);
                }}
              />
              <Button
                variant="secondary"
                title={t("campus.dm.hide")}
                onPress={() => {
                  setMenu(false);
                  void act(() => dmHideThread(sb, id), t("campus.dm.hidden"), () => router.back());
                }}
              />
              <Button
                variant="danger"
                title={t("campus.dm.blockUser")}
                onPress={() => {
                  setMenu(false);
                  setBlock(true);
                }}
              />
              <Button variant="ghost" title={t("common.cancel")} onPress={() => setMenu(false)} />
            </>
          }
        >
          <AppText muted>{name}</AppText>
        </Dialog>
      ) : null}
      {picked ? (
        <Dialog
          open
          title={t("campus.dm.messageActions")}
          onClose={() => setPicked(null)}
          actions={
            <>
              {picked.is_mine ? (
                <Button
                  variant="danger"
                  title={t("campus.dm.delete")}
                  onPress={() => {
                    const m = picked;
                    setPicked(null);
                    void act(() => dmDeleteMessage(sb, m.id), t("campus.dm.deletedToast"), () => void load());
                  }}
                />
              ) : (
                <Button
                  variant="secondary"
                  title={t("campus.dm.report")}
                  onPress={() => {
                    setReport(picked.id);
                    setPicked(null);
                  }}
                />
              )}
              <Button variant="ghost" title={t("common.cancel")} onPress={() => setPicked(null)} />
            </>
          }
        >
          {picked.is_mine ? <AppText>{t("campus.dm.deleteBody")}</AppText> : <AppText numberOfLines={4} muted>{picked.body}</AppText>}
        </Dialog>
      ) : null}
      {report ? <ReportDialog target="dm_message" id={report} onClose={() => setReport(null)} /> : null}
      {block && th ? (
        <BlockDialog
          user={th.other_id}
          onClose={(blocked) => {
            setBlock(false);
            if (blocked) router.back();
          }}
        />
      ) : null}
    </Screen>
  );
}
