"use client";

import { Icon, useToast } from "@unimate/ui";
import { useI18n } from "@unimate/i18n/react";
import { useEffect, useRef, useState } from "react";
import { useUser } from "@/components/user";
import { MAX_RECORD_MS, transcribeRecording } from "./lecture";
import s from "./AiStudyPage.module.css";

const clock = (ms: number) => {
  const t = Math.floor(ms / 1000);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
type Phase = "idle" | "recording" | "paused" | "stopped" | "working";

/** Pill + inline panel: record with MediaRecorder (32 kbps webm), pause/resume, timer, then transcribe into a text document. */
export function LectureRecorder({ onDone }: { onDone: () => void }) {
  const { t, locale, date } = useI18n();
  const user = useUser();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [ms, setMs] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const blob = useRef<Blob | null>(null);
  const last = useRef(0);
  const elapsed = useRef(0);

  const running = phase === "recording";
  useEffect(() => {
    if (!running) return;
    last.current = Date.now();
    const id = setInterval(() => {
      const now = Date.now();
      elapsed.current += now - last.current;
      last.current = now;
      setMs(elapsed.current);
      if (elapsed.current >= MAX_RECORD_MS) stop();
    }, 500);
    return () => clearInterval(id);
  }, [running]);
  useEffect(() => () => rec.current?.stream.getTracks().forEach((x) => x.stop()), []);

  async function start() {
    setNotice(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return setNotice(t("lecture.micUnsupported"));
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    } catch {
      return setNotice(t("lecture.micDenied"));
    }
    const r = new MediaRecorder(stream, { mimeType: "audio/webm", audioBitsPerSecond: 32000 });
    chunks.current = [];
    elapsed.current = 0;
    r.ondataavailable = (e) => {
      if (e.data.size) chunks.current.push(e.data);
    };
    r.onstop = () => {
      blob.current = new Blob(chunks.current, { type: "audio/webm" });
      stream.getTracks().forEach((x) => x.stop());
      setPhase("stopped");
    };
    r.start(10_000);
    rec.current = r;
    setMs(0);
    setPhase("recording");
  }
  function stop() {
    if (rec.current && rec.current.state !== "inactive") rec.current.stop();
  }
  function pauseResume() {
    if (phase === "recording") {
      rec.current?.pause();
      setPhase("paused");
    } else {
      rec.current?.resume();
      setPhase("recording");
    }
  }
  async function transcribe() {
    if (!blob.current) return;
    setPhase("working");
    const out = await transcribeRecording(user.id, blob.current, { title: t("lecture.docTitle", { date: date(new Date().toISOString()) }), language: locale }).catch((e) => ({ kind: "failed" as const, message: e instanceof Error ? e.message : "" }));
    setPhase("stopped");
    if (out.kind === "done") {
      toast(t("lecture.done"), "success");
      onDone();
      return close();
    }
    setNotice(out.kind === "not_configured" ? t("lecture.notConfigured") : out.kind === "too_long" ? t("lecture.tooLong") : out.kind === "unsupported" ? t("documents.localUnsupported") : t("lecture.failed", { reason: out.message }));
  }
  function close() {
    if (rec.current && rec.current.state !== "inactive") {
      rec.current.onstop = null;
      rec.current.stop();
      rec.current.stream.getTracks().forEach((x) => x.stop());
    }
    blob.current = null;
    setPhase("idle");
    setNotice(null);
    setOpen(false);
  }

  const status = phase === "recording" ? t("lecture.recording") : phase === "paused" ? t("lecture.paused") : phase === "stopped" ? t("lecture.ready", { duration: clock(ms) }) : phase === "working" ? t("lecture.working") : t("lecture.consent");
  return (
    <>
      <button type="button" className={s.pill} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Icon name="mic" size="sm" />
        <span className={s.pillLabel}>{t("lecture.entry")}</span>
      </button>
      {open ? (
        <div className={s.picker} role="group" aria-label={t("lecture.title")} style={{ flexBasis: "100%", display: "grid", gap: 8, padding: 12 }}>
          <strong aria-live="polite">
            {clock(ms)} <span className={s.muted}>{status}</span>
          </strong>
          {notice ? <small role="status">{notice}</small> : null}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {phase === "idle" ? (
              <button type="button" className={s.pill} onClick={() => void start()}>
                {t("lecture.start")}
              </button>
            ) : null}
            {phase === "recording" || phase === "paused" ? (
              <>
                <button type="button" className={s.pill} onClick={pauseResume}>
                  {phase === "recording" ? t("lecture.pause") : t("lecture.resume")}
                </button>
                <button type="button" className={s.pill} onClick={stop}>
                  {t("lecture.stop")}
                </button>
              </>
            ) : null}
            {phase === "stopped" || phase === "working" ? (
              <button type="button" className={`${s.pill} ${s.pillAccent}`} disabled={phase === "working"} aria-busy={phase === "working"} onClick={() => void transcribe()}>
                {phase === "working" ? t("lecture.working") : t("lecture.transcribe")}
              </button>
            ) : null}
            <button type="button" className={s.pill} disabled={phase === "working"} onClick={close}>
              {t("lecture.cancel")}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
