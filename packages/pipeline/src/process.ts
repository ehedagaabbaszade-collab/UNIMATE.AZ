import { randomUUID } from "node:crypto";
import { PLANS, checkQuota, chunkPages, cleanText, validateUpload, type AiProvider, type FileKind, type PlanId } from "@unimate/core";
import type { GuardedProvider } from "./ai-guard";
import { EMBEDDING_DIMS, embedAll, type ModelMap } from "./ai";
import { PipelineError, sanitizeError } from "./errors";
import { extractDocx, extractPptx, type ExtractedPage } from "./extract/office";
import { extractPdf } from "./extract/pdf";
import { JobRunner, type JobHandler } from "./jobs";
import { OCR_LANGUAGES, type OcrEngine, type PdfPageRasterizer } from "./ocr";
import { QuotaExceededError, consumeQuota } from "./quota";
import { monthStart } from "./quota-periods";
import type { Job, Repository } from "./repository";
import { assertStoragePath } from "./storage-path";

/** Reads objects from private storage using server-side metadata (never trust client-declared size). */
export interface StorageReader {
  /** Real object size in bytes. */
  size(path: string): Promise<number>;
  readHead(path: string, n: number): Promise<Uint8Array>;
  /** Whole object. Only called after size has been validated. */
  read(path: string): Promise<Uint8Array>;
  /** Deletes the transient staging object (the user's original lives on their device). Absent = nothing to delete. */
  remove?(path: string): Promise<void>;
}

export interface ProcessDeps {
  repo: Repository;
  storage: StorageReader;
  provider: AiProvider;
  /** Legacy tier -> model-name map. Ignored when `guard` is set. Production leaves it out. */
  models?: ModelMap;
  /** DB-routed, budget-guarded provider for the `embed` task. Without it the legacy ModelMap path is used. */
  guard?: GuardedProvider;
  ocr?: OcrEngine;
  rasterizePdfPage?: PdfPageRasterizer;
  now?: () => Date;
  chunk?: { maxChars: number; overlap: number };
  embedBatchSize?: number;
}

export interface ProcessResult {
  pages: number;
  chunks: number;
  ocrPages: number;
  /** Pages that had no text and could not be OCR-ed (no engine/rasterizer, or plan lacks OCR). */
  emptyPages: number[];
}

const HEAD_BYTES = 16;

/** Text OCR-ed in the user's browser (scanned PDFs / photos). Page numbers are the source's own, so citations say "s. N". */
export interface ClientOcrPage {
  page: number;
  text: string;
}
export const MAX_CLIENT_OCR_PAGES = 40;
const MAX_OCR_PAGE_CHARS = 10_000;
export const MAX_CLIENT_OCR_CHARS = 200_000;

/** Trust-boundary parse of client OCR text (body or job payload): drops anything malformed, caps pages and size. */
export function parseClientOcr(v: unknown): ClientOcrPage[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<number>();
  const out: ClientOcrPage[] = [];
  for (const x of v) {
    const r = x as { page?: unknown; text?: unknown } | null;
    if (!r || !Number.isInteger(r.page) || (r.page as number) < 1 || (r.page as number) > 10_000 || typeof r.text !== "string" || seen.has(r.page as number)) continue;
    seen.add(r.page as number);
    out.push({ page: r.page as number, text: r.text.slice(0, MAX_OCR_PAGE_CHARS) });
    if (out.length >= MAX_CLIENT_OCR_PAGES) break;
  }
  return out;
}
const basename = (p: string) => p.split("/").pop() ?? p;

async function extractByKind(
  kind: FileKind,
  bytes: Uint8Array,
  checkPages: (pages: number) => void,
  transferPdf: boolean,
): Promise<ExtractedPage[]> {
  switch (kind) {
    case "pdf":
      return extractPdf(bytes, { checkPages, transfer: transferPdf });
    case "docx":
      return extractDocx(bytes);
    case "pptx":
      return extractPptx(bytes, { checkPages });
    case "png":
    case "jpg":
      return [{ page: 1, text: "", hasText: false }]; // image: OCR is the only way to get text
  }
}

/**
 * validate -> extract -> OCR fallback -> cleanText -> chunk -> embed -> store.
 * Idempotent: stored pages/chunks for the document are replaced atomically, so a retry is safe.
 * Throws PipelineError; `retryable` is true only for transient causes (provider/network).
 */
export async function processDocument(
  deps: ProcessDeps,
  documentId: string,
  /** When set, the final write is fenced on this job still being 'running' and locked by this worker. */
  fence?: { jobId: string; workerId: string; /** job attempt number: a retry is new spend, so it gets new request ids */ attempt?: number; /** browser-side OCR text from the job payload */ clientOcr?: ClientOcrPage[] },
): Promise<ProcessResult> {
  const { repo, storage } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const beat = async () => {
    if (fence && !(await repo.heartbeatJob(fence.jobId, fence.workerId, now))) throw new PipelineError("lock_lost", "Job lock was lost", false);
  };
  const doc = await repo.getDocument(documentId);
  if (!doc) throw new PipelineError("not_found", "Document not found", false);
  assertStoragePath(doc.storagePath, doc.userId); // before ANY storage call
  await repo.setDocumentStatus(documentId, "processing");

  const plan: PlanId = await repo.getPlan(doc.userId, now);
  const checkPages = (n: number) => {
    const r = checkQuota(plan, { aiMessagesToday: 0, docsThisMonth: 0 }, { type: "upload_doc", pages: n });
    if (!r.allowed) throw new QuotaExceededError(r.reason, r.message, r.limit);
  };
  const ocrAllowed = checkQuota(plan, { aiMessagesToday: 0, docsThisMonth: 0 }, { type: "use_feature", feature: "ocr" }).allowed;
  const clientOcr = ocrAllowed ? (fence?.clientOcr ?? []) : [];
  // Photos and lecture recordings are never staged as documents: their text arrives pre-extracted from the client.
  const textOnly = clientOcr.length > 0 && /^(image\/(png|jpeg)|audio\/[a-z0-9.+-]+)$/.test(doc.mimeType);

  let bytes: Uint8Array | null = null;
  let kind: FileKind | undefined;
  let extracted: ExtractedPage[];
  let ocrPages = 0;
  if (textOnly) {
    extracted = clientOcr.map((p) => ({ page: p.page, text: p.text, hasText: p.text.trim().length > 0 }));
    ocrPages = extracted.filter((p) => p.hasText).length;
  } else {
    // 1. validate with server-read size and head bytes
    const size = await storage.size(doc.storagePath);
    const head = await storage.readHead(doc.storagePath, HEAD_BYTES);
    const v = validateUpload({
      name: doc.originalFilename ?? basename(doc.storagePath),
      size,
      mimeType: doc.mimeType,
      headBytes: head,
    });
    if (!v.ok) throw new PipelineError(v.error, v.message, false);
    kind = v.kind;
    // 2. extract (zip containers are checked against ARCHIVE_LIMITS before inflating, inside extract*)
    // 3. plan page cap, checked from the PDF page count / PPTX slide list BEFORE text extraction, and again on the result.
    bytes = await storage.read(doc.storagePath);
    // pdf.js detaches its input; only copy when the PDF bytes are still needed afterwards (page rasterisation for OCR)
    extracted = await extractByKind(v.kind, bytes, checkPages, !deps.rasterizePdfPage);
    // browser OCR fills the scanned pages of a PDF (same page numbers)
    const byPage = new Map(clientOcr.map((p) => [p.page, p.text]));
    extracted = extracted.map((p) => {
      const t = p.hasText ? undefined : byPage.get(p.page);
      if (t === undefined || t.trim().length === 0) return p;
      ocrPages++;
      return { ...p, text: t, hasText: true };
    });
  }
  if (extracted.length === 0) throw new PipelineError("no_pages", "Document has no pages", false);
  checkPages(extracted.length);

  // 4. OCR fallback for pages without text
  const pages = extracted.map((p) => ({ ...p }));
  const empty = pages.filter((p) => !p.hasText);
  if (empty.length > 0 && kind) {
    const canRaster = kind === "png" || kind === "jpg" || !!deps.rasterizePdfPage;
    if (ocrAllowed && deps.ocr && canRaster) {
      for (const p of empty) {
        await beat();
        const image = kind === "png" || kind === "jpg" ? bytes! : await deps.rasterizePdfPage!(bytes!, p.page);
        p.text = await deps.ocr.recognize(image, { languages: OCR_LANGUAGES });
        p.hasText = p.text.trim().length > 0;
        if (p.hasText) ocrPages++;
      }
    }
  }
  // eslint-disable-next-line no-useless-assignment -- intentional: drop the reference so the buffer can be GC'd
  bytes = null; // release the file buffer before chunking/embedding
  const emptyPages = pages.filter((p) => !p.hasText).map((p) => p.page);
  if (emptyPages.length === pages.length) {
    const why = !ocrAllowed
      ? "no extractable text and OCR is not included in the plan"
      : !deps.ocr
        ? "no extractable text and no OCR engine is configured"
        : "no extractable text found";
    throw new PipelineError("no_text", why, false);
  }

  // 5. clean + chunk
  const cleaned = pages.map((p) => ({ page: p.page, text: cleanText(p.text) }));
  const chunks = chunkPages(cleaned, { ...(deps.chunk ?? { maxChars: 1200, overlap: 150 }), docId: documentId });
  if (chunks.length === 0) throw new PipelineError("no_text", "no extractable text found", false);

  // 6. embed (transient provider failures are retryable via the job runner)
  const vectors = await embedAll(
    { repo, provider: deps.provider, ...(deps.models ? { models: deps.models } : {}) },
    doc.userId,
    chunks.map((c) => c.text),
    deps.embedBatchSize,
    beat,
    deps.guard
      ? { guard: deps.guard, plan, requestBase: fence ? `job:${fence.jobId}:${fence.attempt ?? 0}` : `doc:${documentId}:${randomUUID()}` }
      : undefined,
    "passage",
  );
  if (vectors.some((x) => x.length !== EMBEDDING_DIMS)) throw new PipelineError("embed_dims", "Bad embedding dimensions", false);

  // 7. store atomically, then flip status
  await repo.commitDocumentContent({
    documentId,
    pages: cleaned.map((p) => ({ page: p.page, text: p.text })),
    chunks: chunks.map((c, i) => ({
      index: i,
      pageStart: c.page,
      pageEnd: c.pageEnd,
      text: c.text,
      tokenCount: Math.ceil(c.text.length / 4),
      embedding: vectors[i]!,
      sourceId: c.id,
    })),
    pageCount: pages.length,
    ...(fence ? { fence } : {}),
  });
  return { pages: pages.length, chunks: chunks.length, ocrPages, emptyPages };
}

/**
 * Terminal state reached: delete the staging object, then record that the cloud copy is gone. Best effort and never
 * throws (a leftover object is harmless and a later run retries); the row is only marked once the delete succeeded.
 */
export async function dropStagingCopy(deps: Pick<ProcessDeps, "repo" | "storage">, documentId: string): Promise<void> {
  try {
    if (!deps.storage.remove) return;
    const doc = await deps.repo.getDocument(documentId);
    if (!doc?.localOriginal) return; // legacy / import-resource rows: the cloud object is the only copy
    assertStoragePath(doc.storagePath, doc.userId);
    await deps.storage.remove(doc.storagePath);
    await deps.repo.markCloudCopyRemoved(documentId);
  } catch (e) {
    console.error("staging cleanup failed", e instanceof Error ? e.name : "unknown");
  }
}

/** Scheduled sweep: removes staging objects of terminal or >24h-old documents that the job path missed. Returns count removed. */
export async function sweepStaging(deps: Pick<ProcessDeps, "repo" | "storage">, now: Date = new Date(), limit = 100): Promise<number> {
  if (!deps.storage.remove) return 0;
  let n = 0;
  for (const d of await deps.repo.listStagingToSweep(now, limit)) {
    try {
      assertStoragePath(d.storagePath, d.userId);
      await deps.storage.remove(d.storagePath);
      await deps.repo.markCloudCopyRemoved(d.id);
      n++;
    } catch (e) {
      console.error("staging sweep failed", e instanceof Error ? e.name : "unknown");
    }
  }
  return n;
}

/** Handlers + terminal-failure hook that wire processDocument into the JobRunner. */
export function documentJobRunner(deps: ProcessDeps, workerId: string, opts: { staleLockMs?: number } = {}): JobRunner {
  const handler: JobHandler = async (job) => {
    await processDocument(deps, job.documentId, { jobId: job.id, workerId, attempt: job.attempts, clientOcr: parseClientOcr(job.payload.clientOcr) });
    await dropStagingCopy(deps, job.documentId);
  };
  return new JobRunner({
    repo: deps.repo,
    workerId,
    handlers: { extract_text: handler },
    ...(opts.staleLockMs ? { staleLockMs: opts.staleLockMs } : {}),
    onTerminalFailure: async (job: Job, error: string) => {
      let first: unknown;
      try {
        // never overwrite a document that already became ready (e.g. committed just before a lock expiry)
        await deps.repo.setDocumentStatus(job.documentId, "failed", { error, unlessStatus: "ready" });
      } catch (e) {
        first = e;
      }
      await dropStagingCopy(deps, job.documentId);
      const period = job.payload.quotaPeriod;
      // exactly once: the 'quotaReleased' marker and the counter decrement commit together
      if (typeof period === "string") await deps.repo.releaseJobUsage(job, "upload_doc", period);
      if (first) throw first;
    },
  });
}

/**
 * Entry point used by the process-document function: ownership check, atomic monthly-document quota,
 * idempotent enqueue. A repeated submit returns the existing job without consuming quota again.
 */
export async function submitDocument(
  deps: { repo: Repository; now?: () => Date },
  input: { documentId: string; userId: string; clientOcr?: ClientOcrPage[] },
): Promise<{ job: Job; created: boolean }> {
  const now = (deps.now ?? (() => new Date()))();
  const doc = await deps.repo.getDocument(input.documentId);
  if (!doc || doc.userId !== input.userId) throw new PipelineError("not_found", "Document not found", false);
  if (doc.status === "pending_upload") throw new PipelineError("not_uploaded", "Document has not been uploaded yet", false);

  // Retry after a terminal failure: the base key is spent, so a failed/dead latest job gets the next numbered key.
  const base = `process-document:${doc.id}`;
  let key = base;
  for (let n = 1, j = await deps.repo.getJobByIdempotencyKey(key); j; n++) {
    if (j.state !== "failed" && j.state !== "dead") break;
    if (n > 5) throw new PipelineError("retry_limit", "Too many retries for this document", false);
    key = `${base}:${n}`;
    j = await deps.repo.getJobByIdempotencyKey(key);
  }

  const isRetry = key !== base;
  // The re-uploaded object must be findable by the sweep even if the quota check below rejects the retry.
  if (isRetry) await deps.repo.markCloudCopyRemoved(doc.id, false);
  const plan = await deps.repo.getPlan(input.userId, now);
  // Browser OCR text is only honoured on plans with the ocr feature (processDocument ignores it otherwise anyway).
  const clientOcr = PLANS[plan].features.includes("ocr") ? (input.clientOcr ?? []) : [];
  if (clientOcr.reduce((n, p) => n + p.text.length, 0) > MAX_CLIENT_OCR_CHARS)
    throw new PipelineError("bad_request", `Scanned text is too long (max ${MAX_CLIENT_OCR_CHARS} characters)`, false);
  const reservation = await consumeQuota(deps.repo, input.userId, plan, { type: "upload_doc", pages: 1 }, now);
  try {
    // Reopen before enqueueing so a worker that claims the new job is never overwritten; never clobber 'processing'.
    if (isRetry && doc.status === "failed") await deps.repo.setDocumentStatus(doc.id, "uploaded", { error: null, unlessStatus: "processing" });
    const job = await deps.repo.enqueueJob({
      documentId: doc.id,
      userId: doc.userId,
      kind: "extract_text",
      idempotencyKey: key,
      payload: { quotaPeriod: monthStart(now), ...(clientOcr.length ? { clientOcr } : {}) },
      runAfter: now,
    });
    if (!job.created) await reservation.release();
    return { job, created: job.created ?? false };
  } catch (e) {
    // The insert may have committed before the error surfaced: look the job up before giving the unit back.
    const existing = await deps.repo.getJobByIdempotencyKey(key).catch(() => null);
    if (existing) return { job: existing, created: false };
    await reservation.release().catch(() => {});
    throw new PipelineError("enqueue_failed", sanitizeError(e), true);
  }
}
