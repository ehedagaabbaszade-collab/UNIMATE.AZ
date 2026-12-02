import { processDocument, transcribeLecture } from "@/lib/edge-client";
import { LocalFilesUnsupportedError, removeLocal, saveLocal } from "@/lib/local-files";
import { getBrowserClient } from "@/lib/supabase/browser";
import { storagePathFor } from "@/features/documents/upload";

/** OpenAI transcription limit; MediaRecorder runs at 32 kbps (about 100 minutes). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_RECORD_MS = 95 * 60 * 1000;

export type LectureOutcome = { kind: "done" } | { kind: "too_long" } | { kind: "unsupported" } | { kind: "not_configured" } | { kind: "failed"; message: string };

/** Same steps as mobile: row + local copy (always kept) -> staging upload -> transcribe-lecture (deletes it) -> process-document with the text sections. */
export async function transcribeRecording(userId: string, blob: Blob, o: { title: string; language: string }): Promise<LectureOutcome> {
  if (blob.size < 1 || blob.size > MAX_AUDIO_BYTES) return { kind: "too_long" };
  const mime = blob.type.split(";")[0] || "audio/webm";
  const sb = getBrowserClient();
  const path = storagePathFor(userId, crypto.randomUUID(), "webm");
  const ins = await sb.from("documents").insert({ user_id: userId, title: o.title, original_filename: "lecture.webm", storage_path: path, mime_type: mime, size_bytes: blob.size, idempotency_key: crypto.randomUUID(), local_original: true }).select("id").single<{ id: string }>();
  if (ins.error) return { kind: "failed", message: ins.error.message };
  const id = ins.data.id;
  try {
    await saveLocal(userId, id, blob);
  } catch (e) {
    await sb.from("documents").delete().eq("id", id);
    return e instanceof LocalFilesUnsupportedError ? { kind: "unsupported" } : { kind: "failed", message: e instanceof Error ? e.message : "" };
  }
  const up = await sb.storage.from("documents").upload(path, blob, { contentType: mime, upsert: false });
  if (up.error) {
    await sb.from("documents").delete().eq("id", id);
    await removeLocal(userId, id).catch(() => {});
    return { kind: "failed", message: up.error.message };
  }
  const tr = await transcribeLecture(path, mime, o.language);
  if (!tr.ok) {
    await sb.storage.from("documents").remove([path]).catch(() => {}); // the function deletes it too; covers an unreachable function
    return tr.error.kind === "provider_not_configured" ? { kind: "not_configured" } : { kind: "failed", message: tr.error.message ?? tr.error.code ?? tr.error.kind };
  }
  const upd = await sb.from("documents").update({ status: "uploaded" }).eq("id", id);
  if (upd.error) return { kind: "failed", message: upd.error.message };
  const proc = await processDocument(id, tr.data.pages);
  return proc.ok ? { kind: "done" } : { kind: "failed", message: proc.error.message ?? proc.error.code ?? proc.error.kind };
}
