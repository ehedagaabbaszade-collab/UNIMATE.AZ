import type { SupabaseClient } from "@supabase/supabase-js";
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import type { EdgeError } from "../../lib/edge";
import { processDocument, transcribeLecture } from "../../lib/edge-client";
import { removeLocal, saveLocal } from "../../lib/local-files";
import { storagePathFor } from "../../lib/upload";

/** OpenAI transcription upload limit; the function enforces it too. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export type LectureOutcome =
  | { kind: "done"; documentId: string }
  | { kind: "too_long" }
  | { kind: "not_configured" }
  | { kind: "failed"; message: string };

/**
 * Recording -> documents row + device copy (the recording stays local whatever happens) -> transient staging upload ->
 * transcribe-lecture (deletes the staged audio) -> process-document with the transcript as pre-extracted text sections.
 * Not configured (503): the row and local recording are kept and the caller shows an honest notice.
 */
export async function transcribeRecording(sb: SupabaseClient, userId: string, o: { uri: string; title: string; language: string }): Promise<LectureOutcome> {
  let bytes: ArrayBuffer;
  try {
    bytes = await new File(o.uri).arrayBuffer();
  } catch (e) {
    return { kind: "failed", message: e instanceof Error ? e.message : "" };
  }
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_AUDIO_BYTES) return { kind: "too_long" };

  const path = storagePathFor(userId, Crypto.randomUUID(), "m4a");
  const ins = await sb
    .from("documents")
    .insert({ user_id: userId, title: o.title, original_filename: "lecture.m4a", storage_path: path, mime_type: "audio/m4a", size_bytes: bytes.byteLength, idempotency_key: Crypto.randomUUID(), local_original: true })
    .select("id")
    .single<{ id: string }>();
  if (ins.error) return { kind: "failed", message: ins.error.message };
  const docId = ins.data.id;
  const abandon = async () => {
    await sb.storage.from("documents").remove([path]).catch(() => {});
  };
  try {
    await saveLocal(userId, docId, "m4a", bytes);
  } catch (e) {
    await sb.from("documents").delete().eq("id", docId);
    return { kind: "failed", message: e instanceof Error ? e.message : "" };
  }
  const up = await sb.storage.from("documents").upload(path, bytes, { contentType: "audio/m4a", upsert: false });
  if (up.error) {
    await sb.from("documents").delete().eq("id", docId);
    removeLocal(userId, docId);
    return { kind: "failed", message: up.error.message };
  }
  const tr = await transcribeLecture(path, "audio/m4a", o.language);
  if (!tr.ok) {
    await abandon(); // the function deletes it too; this covers an unreachable function
    return tr.error.kind === "provider_not_configured" ? { kind: "not_configured" } : { kind: "failed", message: failMessage(tr.error) };
  }
  const upd = await sb.from("documents").update({ status: "uploaded" }).eq("id", docId);
  if (upd.error) return { kind: "failed", message: upd.error.message };
  const proc = await processDocument(docId, tr.data.pages);
  return proc.ok ? { kind: "done", documentId: docId } : { kind: "failed", message: failMessage(proc.error) };
}

const failMessage = (e: EdgeError) => e.message ?? e.code ?? e.kind;
