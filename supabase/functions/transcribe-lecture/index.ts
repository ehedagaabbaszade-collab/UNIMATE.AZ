// UNTESTED (no Deno available). Thin adapter: authenticate -> parseTranscribeRequest -> transcribeLecture (packages/pipeline, tested).
// Without AI_ASR_API_KEY + AI_ASR_MODEL it answers 503 ai_not_configured (the client keeps the recording locally).
//
// POST { path, mime, language? }  path = audio the user staged under `<uid>/`  -> 200 { text, segments, pages }
// The staged audio is deleted on every handled path; isolate kills are covered by sweepStaging via the documents row.
import { createAsrFromEnv, parseTranscribeRequest, transcribeLecture } from "@unimate/pipeline";
import { authenticate, errorResponse, json, preflight, readBody, repository, storageReader } from "../_shared/runtime.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });
  try {
    const userId = await authenticate(req);
    if (!userId) return json(req, 401, { error: "unauthorized" });
    const request = parseTranscribeRequest(await readBody(req));
    const r = await transcribeLecture({ repo: repository(), storage: storageReader(), asr: createAsrFromEnv(Deno.env.toObject()) }, userId, request);
    return json(req, 200, r);
  } catch (e) {
    return errorResponse(req, e);
  }
});
