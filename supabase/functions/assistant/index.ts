// UNTESTED (no Deno available). Thin adapter: authenticate -> parseAssistantRequest (zod) -> assistantReply in
// packages/pipeline (tested: daily AI quota, guarded `chat` route + budget, opt-in memory, owner-only document retrieval).
//
// POST { mode?, message, history?, documentId?, language? } (user JWT) -> 200 { reply, memoryAdded: [{ category, content }] }
// 503 { error: "ai_not_configured" } when no route/provider is configured; the reply is never faked.
import { SqlMemoryStore, assistantReply, parseAssistantRequest } from "@unimate/pipeline";
import { aiConfig, authenticate, executor, preflight, errorResponse, json, readBody, repository } from "../_shared/runtime.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, 405, { error: "method_not_allowed" });
  try {
    const userId = await authenticate(req);
    if (!userId) return json(req, 401, { error: "unauthorized" });
    const request = parseAssistantRequest(await readBody(req));
    const { guard } = aiConfig();
    return json(req, 200, await assistantReply({ repo: repository(), guard, memory: new SqlMemoryStore(executor) }, { userId, request }));
  } catch (e) {
    return errorResponse(req, e);
  }
});
