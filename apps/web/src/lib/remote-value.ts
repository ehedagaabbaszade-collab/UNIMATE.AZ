"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";

/**
 * Server-backed value with the same shape as useLocalValue ({ value, ready, update }) plus `error` ("load" | "save" | null) and `reload`.
 * `update` applies optimistically and persists the diff in order; if a save fails the server copy is reloaded
 * (so the screen never shows data that was not stored) and `error` is set.
 */
export function useRemoteValue<T>(o: { id: string; schema: z.ZodType<T>; initial: T; load: () => Promise<T>; save: (prev: T, next: T) => Promise<void> }) {
  const [value, setValue] = useState<T>(o.initial);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const [nonce, setNonce] = useState(0);
  const loadFailed = useRef(false); // while true the screen shows a retry, and nothing may be written over unknown server data
  const latest = useRef(value);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const opts = useRef(o);
  opts.current = o;

  useEffect(() => {
    let alive = true;
    queue.current
      .then(() => opts.current.load())
      .then((v) => {
        if (!alive) return;
        latest.current = v;
        setValue(v);
        setReady(true);
        loadFailed.current = false;
        setError((e) => (e === "load" ? null : e));
      })
      .catch(() => {
        if (alive) {
          loadFailed.current = true;
          setError("load");
          setReady(true);
        }
      });
    return () => {
      alive = false;
    };
  }, [o.id, nonce]);

  const update = useCallback((fn: (prev: T) => T): boolean => {
    if (loadFailed.current) return false;
    const prev = latest.current;
    const next = fn(prev);
    if (!opts.current.schema.safeParse(next).success) return false; // never send a shape that would not load back
    latest.current = next;
    setValue(next);
    queue.current = queue.current
      .then(() => opts.current.save(prev, next))
      .then(() => setError((e) => (e === "save" ? null : e)))
      .catch(() => {
        setError("save");
        setNonce((n) => n + 1); // drop the optimistic state, show what the server holds
      });
    return true;
  }, []);

  return { value, ready, error, update, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/** Handles the device-local copy used before server sync. The copy is kept; a flag key records that it was handled. */
export function localImport<T>(key: string, schema: z.ZodType<T>) {
  const flag = `${key}.migrated`;
  return {
    readLocal: async (): Promise<T | null> => {
      try {
        if (window.localStorage.getItem(flag)) return null;
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        const parsed = schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
    markMigrated: async () => {
      try {
        window.localStorage.setItem(flag, "1");
      } catch {
        // storage blocked: the server has the data; worst case the import is skipped next time because the server is non-empty
      }
    },
  };
}
