import { randomUUID } from "node:crypto";
import {
  AssistantRequestSchema,
  buildAssistantMessages,
  buildMemoryExtractionPrompt,
  parseMemoryFacts,
  type AssistantLanguage,
  type AssistantRequest,
  type HistoryTurn,
  type MemoryItem,
} from "@unimate/core";
import { embedAll } from "./ai";
import { subRequestId, type GuardedProvider } from "./ai-guard";
import { PipelineError, isBillable } from "./errors";
import { extractJson } from "./generate";
import { consumeQuota } from "./quota";
import type { Repository } from "./repository";
import type { SqlExecutor } from "./sql-repository";

export function parseAssistantRequest(body: unknown): AssistantRequest {
  const r = AssistantRequestSchema.safeParse(body);
  if (!r.success) throw new PipelineError("bad_request", `Invalid request: ${r.error.issues[0]?.path.join(".") || "body"}`.slice(0, 200), false);
  return r.data;
}

/** Memory access for the assistant. Implementations return nothing / refuse while the user has not opted in. */
export interface MemoryStore {
  enabled(userId: string): Promise<boolean>;
  list(userId: string): Promise<MemoryItem[]>;
  add(userId: string, item: MemoryItem): Promise<void>;
}

/** Over the service_role RPCs of migration 20260101006500 (they re-check profiles.ai_memory_enabled). */
export class SqlMemoryStore implements MemoryStore {
  constructor(private readonly exec: SqlExecutor) {}
  async enabled(userId: string): Promise<boolean> {
    const { rows } = await this.exec.service((q) => q.query<{ e: boolean }>("select ai_memory_enabled as e from public.profiles where id = $1", [userId]));
    return rows[0]?.e === true;
  }
  async list(userId: string): Promise<MemoryItem[]> {
    const { rows } = await this.exec.service((q) => q.query<MemoryItem>("select category, content from public.ai_memory_service_list($1)", [userId]));
    return rows.map((r) => ({ category: r.category, content: r.content }));
  }
  async add(userId: string, m: MemoryItem): Promise<void> {
    await this.exec.service((q) => q.query("select public.ai_memory_service_add($1, $2, $3)", [userId, m.category, m.content]));
  }
}

export interface AssistantDeps {
  repo: Repository;
  guard: GuardedProvider;
  memory: MemoryStore;
  now?: () => Date;
  topK?: number;
  minSimilarity?: number;
}
export interface AssistantResult {
  reply: string;
  memoryAdded: MemoryItem[];
}

/**
 * One assistant turn. Quota (1 ai_message) -> memory (only when opted in) -> optional document retrieval (owner only)
 * -> reply on the `chat` route -> best-effort memory extraction (skipped when memory is off or the model output is bad).
 */
export async function assistantReply(deps: AssistantDeps, input: { userId: string; request: AssistantRequest; requestId?: string }): Promise<AssistantResult> {
  const { repo, guard, memory } = deps;
  const { userId, request } = input;
  const requestBase = input.requestId ?? randomUUID();
  const now = (deps.now ?? (() => new Date()))();
  const language: AssistantLanguage = request.language ?? (await repo.getLocale(userId));

  if (request.documentId) {
    const doc = await repo.getDocument(request.documentId);
    if (!doc || doc.userId !== userId) throw new PipelineError("not_found", "Document not found", false);
    if (doc.status !== "ready") throw new PipelineError("not_ready", "Document is not ready yet", false);
  }

  const plan = await repo.getPlan(userId, now);
  const reservation = await consumeQuota(repo, userId, plan, { type: "ai_message" }, now);
  let spent = false;
  try {
    const memOn = await memory.enabled(userId);
    const known = memOn ? await memory.list(userId) : [];
    let documentContext: string | undefined;
    if (request.documentId) {
      const [qVec] = await embedAll({ repo, provider: undefined as never }, userId, [request.message], 64, undefined, { guard, plan, requestBase }, "query");
      spent = true;
      const chunks = (await repo.matchChunks(userId, qVec!, request.documentId, deps.topK ?? 6)).filter((c) => c.similarity >= (deps.minSimilarity ?? 0.2));
      if (chunks.length) documentContext = chunks.map((c) => `[${c.id}] (page ${c.pageStart ?? "?"})\n${c.text}`).join("\n\n");
    }
    const m = buildAssistantMessages({
      mode: request.mode,
      language,
      memory: known,
      history: (request.history ?? []) as HistoryTurn[],
      userMessage: request.message,
      ...(documentContext ? { documentContext } : {}),
    });
    const gen = await guard.generate({ userId, plan, requestId: subRequestId(requestBase, "reply") }, m.task, { system: m.system, prompt: m.prompt, maxOutputTokens: m.maxOutputTokens });
    spent = true;
    const reply = gen.text.trim();

    const memoryAdded: MemoryItem[] = [];
    if (memOn) {
      try {
        const x = buildMemoryExtractionPrompt(request.message, known, language);
        const r = await guard.generate({ userId, plan, requestId: subRequestId(requestBase, "memory") }, "chat", { ...x, maxOutputTokens: 300 });
        for (const f of parseMemoryFacts(extractJson(r.text), known)) {
          await memory.add(userId, f);
          memoryAdded.push(f);
        }
      } catch {
        /* memory is best-effort: a bad or failed extraction never loses the reply */
      }
    }
    return { reply, memoryAdded };
  } catch (e) {
    if (!spent && !isBillable(e)) await reservation.release().catch(() => {});
    throw e;
  }
}
