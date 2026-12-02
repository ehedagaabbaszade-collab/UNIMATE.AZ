"use client";

import { useI18n } from "@unimate/i18n/react";
import { Avatar, Badge, Button, Card, Dialog, EmptyState, ErrorState, Icon, Skeleton, Textarea, useToast } from "@unimate/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useAsync, type AsyncState } from "@/lib/use-async";
import { BlockDialog, ReportDialog, useCampusError } from "./parts";
import { DM_PAGE, DM_REQUEST_LIMIT, dmDeleteMessage, dmGetThread, dmHideThread, dmListMessages, dmListThreads, dmMarkRead, dmRespond, dmSend, dmSetMuted, formatPrice, listingGet, mergeMessages, type DmMessage, type DmThread } from "./social-api";

const sb = () => getBrowserClient();
const POLL_MS = 5000;

function ThreadRow({ th, active }: { th: DmThread; active: boolean }) {
  const { t, relativeTime } = useI18n();
  const name = th.other_name ?? th.other_username ?? t("campus.post.anonymousAuthor");
  const preview = th.last_message ?? t("campus.dm.noPreview");
  return (
    <li>
      <Link
        href={`/campus/messages/${th.thread_id}`}
        className="list-item"
        aria-current={active ? "page" : undefined}
        aria-label={`${name}. ${preview}${th.unread_count > 0 ? `. ${t("campus.dm.unreadBadge", { n: th.unread_count })}` : ""}`}
        style={active ? { borderColor: "var(--primary)" } : undefined}
      >
        <Avatar name={name} src={th.other_avatar_url} size={40} />
        <span className="list-item__main" style={{ flex: 1 }}>
          <span className="row" style={{ gap: 6, minWidth: 0 }}>
            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</strong>
            {th.muted ? <Icon name="notifications" size={14} label={t("campus.dm.mutedLabel")} /> : null}
          </span>
          <span className="um-muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {preview}
          </span>
        </span>
        <span className="stack" style={{ alignItems: "flex-end", gap: 4 }}>
          <span className="um-muted">{relativeTime(th.last_message_at)}</span>
          {th.unread_count > 0 ? <Badge tone="primary">{th.unread_count > 99 ? "99+" : th.unread_count}</Badge> : null}
        </span>
      </Link>
    </li>
  );
}

function Inbox({ list, activeId }: { list: AsyncState<DmThread[]>; activeId: string | undefined }) {
  const { t } = useI18n();
  const rows = list.data ?? [];
  const incoming = rows.filter((x) => x.status === "request" && !x.is_initiator);
  const rest = rows.filter((x) => !(x.status === "request" && !x.is_initiator));
  const group = (title: string, items: DmThread[]) =>
    items.length ? (
      <section className="stack" aria-label={title}>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <ul className="list">
          {items.map((th) => (
            <ThreadRow key={th.thread_id} th={th} active={th.thread_id === activeId} />
          ))}
        </ul>
      </section>
    ) : null;
  if (list.loading && !list.data) return <Skeleton height={200} />;
  if (list.error && !list.data) return <ErrorState title={t("campus.loadFailed")} action={<Button onClick={list.reload}>{t("common.retry")}</Button>} />;
  if (rows.length === 0) return <EmptyState title={t("campus.dm.empty")} description={t("campus.dm.emptyBody")} />;
  return (
    <div className="stack-lg">
      {group(t("campus.dm.requests"), incoming)}
      {group(t("campus.dm.conversations"), rest)}
    </div>
  );
}

function Bubble({ m, onMenu }: { m: DmMessage; onMenu: () => void }) {
  const { t, dateTime } = useI18n();
  const gone = !!m.deleted_at;
  return (
    <div className={`dm-row${m.is_mine ? " dm-row--mine" : ""}`}>
      <div className={`dm-bubble${m.is_mine ? " dm-bubble--mine" : ""}`}>
        <span className={gone ? "um-muted" : undefined} style={gone ? { fontStyle: "italic" } : undefined}>
          {gone ? t("campus.dm.deleted") : m.body}
        </span>
        <div className="um-muted" style={{ textAlign: "right" }}>
          {dateTime(m.created_at, { hour: "2-digit", minute: "2-digit" })}
        </div>
      </div>
      {gone ? null : (
        <Button size="sm" variant="ghost" aria-label={t("campus.dm.messageActions")} onClick={onMenu}>
          <Icon name="more" size={16} />
        </Button>
      )}
    </div>
  );
}

function Thread({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const { toast } = useToast();
  const onError = useCampusError();
  const info = useAsync(() => dmGetThread(sb(), id), [id]);
  const th = info.data;
  const listing = useAsync(() => listingGet(sb(), th!.listing_id!), [th?.listing_id], !!th?.listing_id);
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
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // keep the view at the newest message until the user loads older ones
  const readUpTo = useRef("");
  const first = useRef(true);
  const statusRef = useRef(th?.status);
  statusRef.current = th?.status;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const infoReload = useRef(info.reload);
  infoReload.current = info.reload;

  const load = useCallback(async () => {
    try {
      const rows = await dmListMessages(sb(), id);
      setMsgs((prev) => mergeMessages(prev, rows));
      if (first.current) {
        first.current = false;
        setHasOlder(rows.length >= DM_PAGE);
      }
      setState("ready");
      const newestIncoming = rows.find((r) => !r.is_mine && !r.deleted_at)?.created_at ?? "";
      if (newestIncoming && newestIncoming !== readUpTo.current) {
        readUpTo.current = newestIncoming;
        void dmMarkRead(sb(), id).then(() => changedRef.current(), () => undefined);
      }
    } catch {
      setState((s) => (s === "ready" ? s : "error"));
    }
  }, [id]);

  // shortcut: polling, no Realtime yet; switch to Supabase Realtime when enabled
  useEffect(() => {
    setMsgs([]);
    setState("loading");
    setHasOlder(false);
    first.current = true;
    readUpTo.current = "";
    stick.current = true;
    void load();
    void dmMarkRead(sb(), id).then(() => changedRef.current(), () => undefined);
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void load();
      if (statusRef.current === "request") infoReload.current(); // the other side may accept or decline
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load, id]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs, state]);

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
      await dmSend(sb(), id, body);
      setText("");
      stick.current = true;
      await load();
      if (th?.status === "request") info.reload(); // replying to a request accepts it
      onChanged();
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
      const rows = await dmListMessages(sb(), id, oldest.created_at);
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
      onChanged();
    } catch (e) {
      onError(e);
    }
  };
  const back = (
    <Link className="um-btn um-btn--ghost um-btn--sm" href="/campus/messages">
      ← {t("campus.dm.title")}
    </Link>
  );

  if (state === "loading" || (info.loading && !th))
    return (
      <div className="stack">
        {back}
        <Skeleton height={48} />
        <Skeleton height={48} width="70%" />
        <Skeleton height={48} />
      </div>
    );
  if (state === "error" || (info.error && !th))
    return (
      <div className="stack">
        {back}
        <ErrorState
          title={t("campus.loadFailed")}
          action={
            <Button
              onClick={() => {
                setState("loading");
                info.reload();
                void load();
              }}
            >
              {t("common.retry")}
            </Button>
          }
        />
      </div>
    );
  if (!th)
    return (
      <div className="stack">
        {back}
        <EmptyState title={t("campus.dm.unavailable")} />
      </div>
    );

  return (
    <div className="stack">
      <div className="row row--between">
        <span className="row" style={{ minWidth: 0 }}>
          {back}
          <Link href={`/campus/user/${th.other_id}`}>
            <strong>{name}</strong>
          </Link>
        </span>
        <Button size="sm" variant="ghost" aria-label={t("campus.dm.menu")} onClick={() => setMenu(true)}>
          <Icon name="more" size={16} />
        </Button>
      </div>
      {th.listing_id && listing.data ? (
        <Link href={`/campus/market/${th.listing_id}`} aria-label={`${t("campus.dm.listingLabel")}: ${listing.data.title}`}>
          <Card>
            <span className="um-muted">{t("campus.dm.listingLabel")}</span>
            <div>
              <strong>
                {listing.data.title} · {formatPrice(listing.data.price)}
              </strong>
            </div>
          </Card>
        </Link>
      ) : null}
      {incomingRequest ? (
        <Card>
          <div className="stack">
            <p>{t("campus.dm.requestBanner", { name })}</p>
            <div className="row">
              <Button size="sm" onClick={() => void act(() => dmRespond(sb(), id, true), t("campus.dm.accepted"), info.reload)}>
                {t("campus.dm.accept")}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void act(() => dmRespond(sb(), id, false), t("campus.dm.declined"), info.reload)}>
                {t("campus.dm.decline")}
              </Button>
            </div>
          </div>
        </Card>
      ) : null}
      <div ref={scroller} className="dm-scroll stack" role="log" aria-live="polite">
        {hasOlder ? (
          <div className="row">
            <Button size="sm" variant="ghost" loading={olderBusy} onClick={() => void older()}>
              {t("campus.dm.loadOlder")}
            </Button>
          </div>
        ) : null}
        {msgs.length === 0 ? (
          <p className="um-muted" style={{ textAlign: "center" }}>
            {t("campus.dm.threadEmpty")}
          </p>
        ) : null}
        {msgs.map((m) => (
          <Bubble key={m.id} m={m} onMenu={() => setPicked(m)} />
        ))}
      </div>
      {pendingOut ? <p className="um-muted">{t("campus.dm.pending", { n: Math.min(sentByMe, DM_REQUEST_LIMIT) })}</p> : null}
      {th.status === "declined" ? <p className="um-muted">{t("campus.dm.declinedNote")}</p> : null}
      {!closed ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Textarea label={t("campus.dm.composerLabel")} placeholder={t("campus.dm.placeholder")} value={text} maxLength={4000} rows={2} onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <Button type="submit" loading={sending} disabled={!text.trim()}>
              {t("campus.dm.send")}
            </Button>
          </div>
        </form>
      ) : null}
      {menu ? (
        <Dialog
          open
          title={t("campus.dm.menu")}
          onClose={() => setMenu(false)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setMenu(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setMenu(false);
                  void act(() => dmSetMuted(sb(), id, !th.muted), t(th.muted ? "campus.dm.unmuteDone" : "campus.dm.muteDone"), info.reload);
                }}
              >
                {t(th.muted ? "campus.dm.unmute" : "campus.dm.mute")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setMenu(false);
                  void act(() => dmHideThread(sb(), id), t("campus.dm.hidden"), () => router.push("/campus/messages"));
                }}
              >
                {t("campus.dm.hide")}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setMenu(false);
                  setBlock(true);
                }}
              >
                {t("campus.dm.blockUser")}
              </Button>
            </>
          }
        >
          <p className="um-muted">{name}</p>
        </Dialog>
      ) : null}
      {picked ? (
        <Dialog
          open
          title={t("campus.dm.messageActions")}
          onClose={() => setPicked(null)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setPicked(null)}>
                {t("common.cancel")}
              </Button>
              {picked.is_mine ? (
                <Button
                  variant="danger"
                  onClick={() => {
                    const m = picked;
                    setPicked(null);
                    void act(() => dmDeleteMessage(sb(), m.id), t("campus.dm.deletedToast"), () => void load());
                  }}
                >
                  {t("campus.dm.delete")}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setReport(picked.id);
                    setPicked(null);
                  }}
                >
                  {t("campus.dm.report")}
                </Button>
              )}
            </>
          }
        >
          {picked.is_mine ? <p>{t("campus.dm.deleteBody")}</p> : <p className="um-muted" style={{ overflowWrap: "anywhere" }}>{picked.body}</p>}
        </Dialog>
      ) : null}
      {report ? <ReportDialog target="dm_message" id={report} onClose={() => setReport(null)} /> : null}
      {block ? (
        <BlockDialog
          user={th.other_id}
          onClose={(blocked) => {
            setBlock(false);
            if (blocked) router.push("/campus/messages");
          }}
        />
      ) : null}
    </div>
  );
}

/** Inbox (list + requests) and, when `id` is set, the open thread beside it (desktop) or instead of it (phones). */
export function MessagesPage({ id }: { id?: string }) {
  const { t } = useI18n();
  const list = useAsync(() => dmListThreads(sb()), []);
  return (
    <div className="stack-lg">
      <div className="page-head">
        <p>
          <Link href="/campus">← {t("campus.title")}</Link>
        </p>
        <h1>{t("campus.dm.title")}</h1>
      </div>
      <div className="dm-layout">
        <div className={id ? "dm-pane--narrow-hide" : undefined}>
          <Inbox list={list} activeId={id} />
        </div>
        <div className={id ? undefined : "dm-pane--narrow-hide"}>{id ? <Thread id={id} onChanged={list.reload} /> : <EmptyState title={t("campus.dm.threadTitle")} />}</div>
      </div>
    </div>
  );
}
