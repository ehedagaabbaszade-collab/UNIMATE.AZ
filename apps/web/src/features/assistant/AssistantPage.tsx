"use client";

import { AGENT_MODES } from "@unimate/core";
import { useI18n } from "@unimate/i18n/react";
import { Button, Textarea, useToast } from "@unimate/ui";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { EdgeNotice } from "@/components/EdgeNotice";
import { useUser } from "@/components/user";
import s from "@/features/ai-study/AiStudyPage.module.css";
import { EMPTY_CHAT, assistantKey, chatStoreSchema, findMemoryId, historyTurns, memoryListSchema, type MemoryItem } from "@/lib/assistant";
import type { EdgeError } from "@/lib/edge";
import { askAssistant } from "@/lib/edge-client";
import { useLocalValue } from "@/lib/local-value";
import { getBrowserClient } from "@/lib/supabase/browser";
import { unwrap } from "@/lib/use-async";

const uid = () => crypto.randomUUID();

/** AI assistant chat: mode chips, bubbles, retry, opt-in memory notes with undo. History lives in this browser only (localStorage). */
export function AssistantPage() {
  const { t, locale } = useI18n();
  const user = useUser();
  const { toast } = useToast();
  const q = useSearchParams();
  const docId = q.get("doc");
  const chat = useLocalValue(assistantKey(user.id), chatStoreSchema, EMPTY_CHAT);
  const [useDoc, setUseDoc] = useState(!!docId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; error: EdgeError } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const { mode, messages } = chat.value;

  useEffect(() => {
    if (messages.length > 0 || busy) endRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "end" });
  }, [messages, busy]);

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || busy) return;
    const history = historyTurns(messages);
    setFailed(null);
    setText("");
    setBusy(true);
    chat.update((c) => ({ ...c, messages: [...c.messages, { id: uid(), role: "user" as const, content: message }].slice(-200) }));
    const res = await askAssistant({ mode, message, history, ...(useDoc && docId ? { documentId: docId } : {}), language: locale });
    setBusy(false);
    if (!res.ok) {
      chat.update((c) => ({ ...c, messages: c.messages.slice(0, -1) })); // retry re-adds the user bubble
      return setFailed({ text: message, error: res.error });
    }
    const remembered = res.data.memoryAdded;
    chat.update((c) => ({ ...c, messages: [...c.messages, { id: uid(), role: "assistant" as const, content: res.data.reply, ...(remembered.length ? { remembered } : {}) }].slice(-200) }));
  }

  async function undo(msgId: string, item: MemoryItem) {
    try {
      const sb = getBrowserClient();
      const id = findMemoryId(memoryListSchema.parse(unwrap(await sb.rpc("ai_memory_list"))), item);
      if (id) unwrap(await sb.rpc("ai_memory_delete", { p_id: id }));
      chat.update((c) => ({ ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, remembered: m.remembered?.filter((r) => !(r.category === item.category && r.content === item.content)) } : m)) }));
      toast(t("assistant.undone"), "success");
    } catch {
      toast(t("common.genericError"), "error");
    }
  }

  return (
    <div className={s.page}>
      <div className={s.column}>
        <h1 className={s.hero}>{t("assistant.title")}</h1>
        <div className={s.pills} role="radiogroup" aria-label={t("assistant.title")}>
          {AGENT_MODES.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={m === mode} className={`${s.pill} ${m === mode ? s.pillAccent : ""}`} onClick={() => chat.update((c) => ({ ...c, mode: m }))}>
              {t(`assistant.modes.${m}`)}
            </button>
          ))}
        </div>
        {docId ? (
          <div className={s.pills}>
            <button type="button" aria-pressed={useDoc} className={`${s.pill} ${useDoc ? s.pillAccent : ""}`} onClick={() => setUseDoc((v) => !v)}>
              <span className={s.pillLabel}>{useDoc ? t("assistant.withDoc", { title: q.get("title") ?? "" }) : t("assistant.noDoc")}</span>
            </button>
          </div>
        ) : null}
        {chat.ready && messages.length === 0 && !busy ? <p className={s.muted}>{t("assistant.empty")}</p> : null}
        <div className={s.list} aria-live="polite">
          {messages.map((m) => (
            <div key={m.id} className={`${s.bubble} ${m.role === "user" ? s.mine : s.theirs}`}>
              <p className={s.text}>{m.content}</p>
              {(m.remembered ?? []).map((r) => (
                <small key={`${r.category}-${r.content}`} className={s.cite}>
                  {t("assistant.memorySaved", { text: r.content })}{" "}
                  <Button type="button" size="sm" variant="ghost" onClick={() => void undo(m.id, r)}>
                    {t("assistant.undo")}
                  </Button>
                </small>
              ))}
            </div>
          ))}
          {busy ? (
            <div className={`${s.bubble} ${s.theirs} ${s.muted}`} role="status">
              {t("assistant.thinking")}
            </div>
          ) : null}
        </div>
        {failed ? (
          <div className="stack">
            {failed.error.kind === "provider_not_configured" ? (
              <p className="warn-box" role="alert">
                {t("assistant.notConfigured")}
              </p>
            ) : (
              <EdgeNotice error={failed.error} />
            )}
            {failed.error.kind === "quota_exceeded" ? (
              <Link className={s.pill} href="/plans">
                {t("assistant.plans")}
              </Link>
            ) : null}
            <Button variant="secondary" onClick={() => void send(failed.text)}>
              {t("common.retry")}
            </Button>
          </div>
        ) : null}
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <Textarea
            label={t("assistant.placeholder")}
            value={text}
            maxLength={4000}
            rows={3}
            placeholder={t("assistant.placeholder")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(text);
              }
            }}
          />
          <Button type="submit" disabled={!text.trim() || busy}>
            {t("assistant.send")}
          </Button>
          {messages.length > 0 ? (
            <Button type="button" variant="secondary" onClick={() => chat.update((c) => ({ ...c, messages: [] }))}>
              {t("assistant.clear")}
            </Button>
          ) : null}
        </form>
        <div ref={endRef} />
      </div>
    </div>
  );
}
