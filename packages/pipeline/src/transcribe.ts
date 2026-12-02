import { ProviderNotConfiguredError, type AiProvider, type TranscriptSegment } from "@unimate/core";
import { PipelineError, isBillable } from "./errors";
import { MAX_CLIENT_OCR_PAGES, type ClientOcrPage } from "./process";
import { consumeQuota } from "./quota";
import type { Repository } from "./repository";
import type { StorageReader } from "./process";
import { assertStoragePath } from "./storage-path";

/** Lecture audio staged under `<uid>/` by the client; deleted after every attempt. */
export const AUDIO_MIMES = ["audio/m4a", "audio/mp4", "audio/mpeg", "audio/webm", "audio/wav"] as const;
/** OpenAI /audio/transcriptions limit. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const LANGS = ["az", "tr", "en", "ru"];

export interface TranscribeRequest {
  path: string;
  mime: string;
  language: string;
}

/** Trust-boundary parse. `mime` may carry codec params ("audio/webm;codecs=opus"); only the base type is checked. */
export function parseTranscribeRequest(b: unknown): TranscribeRequest {
  const r = (b ?? {}) as { path?: unknown; mime?: unknown; language?: unknown };
  const mime = typeof r.mime === "string" ? r.mime.split(";")[0]!.trim().toLowerCase() : "";
  if (typeof r.path !== "string") throw new PipelineError("bad_request", "path required", false);
  if (!(AUDIO_MIMES as readonly string[]).includes(mime)) throw new PipelineError("bad_request", "Unsupported audio type", false);
  const language = typeof r.language === "string" && LANGS.includes(r.language) ? r.language : "az";
  return { path: r.path, mime, language };
}

const stamp = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(2, "0");
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/**
 * Groups transcript segments into at most MAX_CLIENT_OCR_PAGES sections for the text-document path. Each section starts
 * with its time range ("[12:05-15:40]"); without segments the plain text is cut into untimed sections at sentence ends.
 */
export function segmentsToPages(r: { text: string; segments?: TranscriptSegment[] }): ClientOcrPage[] {
  const segs: Array<{ start?: number; end?: number; text: string }> = r.segments?.length
    ? r.segments.filter((s) => s.text.trim())
    : (r.text.match(/[^.!?]+[.!?]*\s*/g) ?? []).map((text) => ({ text })).filter((s) => s.text.trim());
  const total = segs.reduce((n, s) => n + s.text.length + 1, 0);
  const target = Math.max(2500, Math.ceil(total / MAX_CLIENT_OCR_PAGES));
  const pages: ClientOcrPage[] = [];
  let buf: string[] = [];
  let size = 0;
  let from: number | undefined;
  let to: number | undefined;
  const flush = () => {
    if (!buf.length) return;
    const label = from !== undefined && to !== undefined ? `[${stamp(from)}-${stamp(to)}]\n` : "";
    pages.push({ page: pages.length + 1, text: label + buf.join(" ").trim() });
    buf = [];
    size = 0;
    from = to = undefined;
  };
  for (const s of segs) {
    if (size >= target) flush();
    from ??= s.start;
    to = s.end ?? to;
    buf.push(s.text.trim());
    size += s.text.length + 1;
  }
  flush();
  return pages;
}

export interface TranscribeDeps {
  repo: Repository;
  storage: StorageReader;
  asr: AiProvider;
  now?: () => Date;
}

/**
 * plan gate (same feature as OCR: PLUS/PRO/GROUP) + daily transcription cap + daily AI quota -> size check -> provider -> ALWAYS delete the staged
 * audio. Provider not configured throws ProviderNotConfiguredError (HTTP 503) and refunds the quota unit.
 */
export async function transcribeLecture(deps: TranscribeDeps, userId: string, req: TranscribeRequest) {
  assertStoragePath(req.path, userId);
  const now = (deps.now ?? (() => new Date()))();
  try {
    const plan = await deps.repo.getPlan(userId, now);
    await consumeQuota(deps.repo, userId, plan, { type: "use_feature", feature: "ocr" }, now);
    // NotConfiguredProvider (env without AI_ASR_*) marks itself `configured = false`: refuse before size/read/quota.
    if (!deps.asr.transcribe || (deps.asr as { configured?: boolean }).configured === false) throw new ProviderNotConfiguredError(deps.asr.name);
    const size = await deps.storage.size(req.path);
    if (size < 1 || size > MAX_AUDIO_BYTES) throw new PipelineError("bad_request", "Audio must be 1 byte to 25 MB", false);
    const perDay = await consumeQuota(deps.repo, userId, plan, { type: "transcribe" }, now);
    let reservation;
    try {
      reservation = await consumeQuota(deps.repo, userId, plan, { type: "ai_message" }, now);
    } catch (e) {
      await perDay.release();
      throw e;
    }
    try {
      const out = await deps.asr.transcribe!(await deps.storage.read(req.path), req.mime, req.language);
      return { text: out.text, segments: out.segments ?? [], pages: segmentsToPages(out) };
    } catch (e) {
      if (!isBillable(e)) await Promise.all([reservation.release(), perDay.release()]);
      throw e;
    }
  } finally {
    await Promise.resolve(deps.storage.remove?.(req.path)).catch(() => {}); // sweepStaging catches anything this misses
  }
}
