import { useI18n } from "@unimate/i18n/react";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { View } from "react-native";
import { Icon } from "../../components/Icon";
import { LoadError } from "../../components/LoadError";
import { AppText, EmptyState, ListGroup, PressableScale, Screen, ScreenHeader, Skeleton } from "../../components/ui";
import { useAsync } from "../../lib/use-async";
import { useUser } from "../../state/session";
import { useTheme } from "../../theme/ThemeProvider";
import { spacing } from "../../theme/tokens";
import { dmListThreads, type DmThread } from "./social-api";
import { Avatar } from "./parts";

function ThreadRow({ th, onOpen }: { th: DmThread; onOpen: () => void }) {
  const { t, relativeTime } = useI18n();
  const { theme } = useTheme();
  const name = th.other_name ?? th.other_username ?? t("campus.post.anonymousAuthor");
  const preview = th.last_message ?? t("campus.dm.noPreview");
  return (
    <PressableScale
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${preview}${th.unread_count > 0 ? `. ${t("campus.dm.unreadBadge", { n: th.unread_count })}` : ""}`}
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: 64, paddingVertical: spacing.sm, paddingHorizontal: spacing.lg }}
    >
      <Avatar uri={th.other_avatar_url} name={name} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <AppText numberOfLines={1} style={{ fontWeight: th.unread_count > 0 ? "700" : "500", flexShrink: 1 }}>
            {name}
          </AppText>
          {th.muted ? (
            <View style={{ opacity: 0.55 }}>
              <Icon name="notifications" size="sm" color={theme.textMuted} label={t("campus.dm.mutedLabel")} />
            </View>
          ) : null}
        </View>
        <AppText variant="caption" muted numberOfLines={1}>
          {preview}
        </AppText>
      </View>
      <View style={{ alignItems: "flex-end", gap: 6 }}>
        <AppText variant="caption" muted>
          {relativeTime(th.last_message_at)}
        </AppText>
        {th.unread_count > 0 ? <View accessibilityElementsHidden style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: theme.active }} /> : null}
      </View>
    </PressableScale>
  );
}

export function MessagesScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { supabase: sb } = useUser();
  const list = useAsync(() => dmListThreads(sb), [sb]);
  const first = useRef(true);
  // Refresh when coming back from a thread (the first focus is the initial load).
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else list.reload();
    }, [list.reload]), // eslint-disable-line react-hooks/exhaustive-deps
  );
  const rows = list.data ?? [];
  const incoming = rows.filter((x) => x.status === "request" && !x.is_initiator);
  const rest = rows.filter((x) => !(x.status === "request" && !x.is_initiator));
  const group = (title: string, items: DmThread[]) =>
    items.length ? (
      <View style={{ gap: spacing.sm }}>
        <AppText variant="heading">{title}</AppText>
        <ListGroup>
          {items.map((th) => (
            <ThreadRow key={th.thread_id} th={th} onOpen={() => router.push(`/campus/messages/${th.thread_id}`)} />
          ))}
        </ListGroup>
      </View>
    ) : null;
  return (
    <Screen>
      <ScreenHeader title={t("campus.dm.title")} />
      {list.loading && !list.data ? (
        <View style={{ gap: spacing.md }}>
          <Skeleton height={64} />
          <Skeleton height={64} />
          <Skeleton height={64} />
        </View>
      ) : list.error && !list.data ? (
        <LoadError onRetry={list.reload} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("campus.dm.empty")} description={t("campus.dm.emptyBody")} />
      ) : (
        <>
          {group(t("campus.dm.requests"), incoming)}
          {group(t("campus.dm.conversations"), rest)}
        </>
      )}
    </Screen>
  );
}
