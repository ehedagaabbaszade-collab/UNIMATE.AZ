import { CAMPUS_PAGE_SIZE, nextPostCursor, type PostCard } from "@unimate/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Cursor } from "./api";
import { dmOpenThread, dmUnreadTotal, signListingPhotos } from "./social-api";

/** Cursor-paginated post list that keeps the last result visible on error/offline. `fetchPage` must be stable per `key`. */
export function usePagedPosts(fetchPage: (cursor: Cursor | null) => Promise<PostCard[]>, key: string) {
  const [items, setItems] = useState<PostCard[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const load = useCallback(
    async (cursor: Cursor | null) => {
      const my = ++seq.current;
      setLoading(true);
      try {
        const rows = await fetchRef.current(cursor);
        if (my !== seq.current) return;
        setItems((prev) => (cursor ? [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))] : rows));
        setHasMore(rows.length >= CAMPUS_PAGE_SIZE);
        setError(null);
      } catch (e) {
        if (my === seq.current) setError(e instanceof Error ? e.message : "error");
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(null), [key]);
  return {
    items,
    hasMore,
    loading,
    error,
    reload: () => void load(null),
    more: () => {
      const c = nextPostCursor(items);
      if (c) void load(c);
    },
    patch: (id: string, change: Partial<PostCard>) => setItems((prev) => prev.map((p) => (p.id === id ? { ...p, ...change } : p))),
  };
}

/** Signed URLs for private listing-photo paths (path -> url); a photo that fails to sign just shows its placeholder. */
export function useSignedUrls(sb: SupabaseClient, paths: readonly string[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = paths.join("|");
  useEffect(() => {
    if (paths.length === 0) return;
    let off = false;
    signListingPhotos(sb, paths)
      .then((m) => !off && setUrls((prev) => ({ ...prev, ...m })))
      .catch(() => undefined);
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sb, key]);
  return urls;
}

/** Unread direct-message total, refreshed whenever the screen regains focus (errors keep the last value). */
export function useDmUnread(sb: SupabaseClient): number {
  const [n, setN] = useState(0);
  useFocusEffect(
    useCallback(() => {
      void dmUnreadTotal(sb).then(setN, () => undefined);
    }, [sb]),
  );
  return n;
}

/** "Message" buttons (profile, listing, study partner): opens or creates the DM thread and navigates to it. */
export function useStartChat(sb: SupabaseClient, onError: (e: unknown) => void) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const start = async (user: string, listing: string | null = null) => {
    setBusy(true);
    try {
      router.push(`/campus/messages/${await dmOpenThread(sb, user, listing)}`);
    } catch (e) {
      onError(e); // blocked / missing / suspended users all read "not available" on purpose
    } finally {
      setBusy(false);
    }
  };
  return { start, busy };
}
