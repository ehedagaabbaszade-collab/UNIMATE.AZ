import { FakeProvider } from "@unimate/core/src/testing";
import type { GenerateRequest } from "@unimate/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asOwnerAs } from "../../db/src/harness";
import { assistantReply, parseAssistantRequest, SqlMemoryStore } from "./assistant";
import { GuardedProvider, SqlAiLedger } from "./ai-guard";
import { PipelineError } from "./errors";
import { NotConfiguredProvider } from "./providers/env";
import { pgliteExecutor } from "./pglite-repository";
import { createEnv, ids, type TestEnv } from "./test-utils";

let env: TestEnv;
let ledger: SqlAiLedger;
let store: SqlMemoryStore;
const ADMIN = "00000000-0000-4000-8000-0000000000d5";
const A = ids.alice;
const raw = async (sql: string, p: unknown[] = []) => (await env.db.query<any>(sql, p)).rows;
const adminSql = (sql: string, p: unknown[] = []) => asOwnerAs(env.db, ADMIN, (tx) => tx.query<any>(sql, p));
const gen = (p: FakeProvider) => p.calls.filter((c): c is GenerateRequest => "prompt" in c);
const run = (provider: FakeProvider, user: string, body: unknown) =>
  assistantReply({ repo: env.repo, guard: new GuardedProvider({ ledger, provider, sleep: async () => {} }), memory: store }, { userId: user, request: parseAssistantRequest(body) });
const replier = (facts: unknown) => new FakeProvider((r) => (r.system?.includes("Extract at most") ? JSON.stringify({ facts }) : "Salam!"));

beforeAll(async () => {
  env = await createEnv();
  await env.db.query("insert into auth.users (id, email) values ($1, 'admin5@example.test')", [ADMIN]);
  await env.db.query("update public.profiles set role = 'admin' where id = $1", [ADMIN]);
  ledger = new SqlAiLedger(pgliteExecutor(env.db));
  store = new SqlMemoryStore(pgliteExecutor(env.db));
  const prov = (await adminSql("select public.admin_set_ai_provider('asst-prov', 'openai', true, null) as id")).rows[0].id;
  const model = (await adminSql("select public.admin_set_ai_model($1, 'asst-model', 'small', 150000, 600000, 15000, 8192, true, false) as id", [prov])).rows[0].id;
  await adminSql("select public.admin_set_ai_route('chat'::public.ai_task, 'free', $1, '{}', 100)", [model]);
  await adminSql("select public.admin_set_ai_budget('global', '*', 'day', 1000000000)");
}, 120_000);
afterAll(async () => {
  await env.db.close();
});
beforeEach(async () => {
  await raw("delete from public.usage_counters");
});

describe("assistantReply", () => {
  it("rejects bad requests", () => {
    expect(() => parseAssistantRequest({ message: "" })).toThrow(PipelineError);
    expect(() => parseAssistantRequest({ message: "x", mode: "hacker" })).toThrow(PipelineError);
  });

  it("memory disabled: one chat call, no extraction, nothing stored, profile language used", async () => {
    const p = replier([{ category: "goals", content: "Pass calculus" }]);
    const r = await run(p, A, { message: "Salam", mode: "tutor" });
    expect(r).toEqual({ reply: "Salam!", memoryAdded: [] });
    expect(gen(p)).toHaveLength(1);
    expect(gen(p)[0]!.system).toContain("Azerbaijani");
    expect((await raw("select count(*)::int as n from public.ai_memory where user_id = $1", [A]))[0].n).toBe(0);
  });

  it("memory enabled: extracts, validates, dedupes, stores as assistant; next turn sees it", async () => {
    await raw("update public.profiles set ai_memory_enabled = true where id = $1", [A]);
    const p = replier([{ category: "goals", content: "Pass calculus" }, { category: "nope", content: "bad" }]);
    const r = await run(p, A, { message: "I must pass calculus", language: "en" });
    expect(r.memoryAdded).toEqual([{ category: "goals", content: "Pass calculus" }]);
    expect((await raw("select source from public.ai_memory where user_id = $1", [A]))[0].source).toBe("assistant");
    const p2 = replier([{ category: "goals", content: "pass CALCULUS" }]);
    const r2 = await run(p2, A, { message: "again" });
    expect(r2.memoryAdded).toEqual([]); // duplicate (case-insensitive)
    expect(gen(p2)[0]!.prompt).toContain("Pass calculus");
  });

  it("garbage extraction output never loses the reply", async () => {
    const p = new FakeProvider((r) => (r.system?.includes("Extract at most") ? "not json" : "Cavab"));
    expect((await run(p, A, { message: "x" })).reply).toBe("Cavab");
  });

  it("document not owned -> not_found, no quota used", async () => {
    await expect(run(replier([]), ids.bob, { message: "x", documentId: "11111111-1111-4111-8111-111111111111" })).rejects.toMatchObject({ code: "not_found" });
    expect((await env.repo.getUsage(ids.bob, new Date())).aiMessagesToday).toBe(0);
  });

  it("unconfigured provider: ProviderNotConfiguredError, quota returned", async () => {
    const g = new GuardedProvider({ ledger, provider: new NotConfiguredProvider("none"), sleep: async () => {} });
    await expect(assistantReply({ repo: env.repo, guard: g, memory: store }, { userId: ids.carol, request: parseAssistantRequest({ message: "x" }) })).rejects.toThrow();
    expect((await env.repo.getUsage(ids.carol, new Date())).aiMessagesToday).toBe(0);
  });
});
