import { ProviderNotConfiguredError } from "@unimate/core";
import { FakeProvider } from "@unimate/core/src/testing";
import { describe, expect, it, vi } from "vitest";
import { PipelineError } from "./errors";
import { createAsrFromEnv } from "./providers/env";
import { OpenAiCompatProvider } from "./providers/openai";
import { MAX_CLIENT_OCR_PAGES } from "./process";
import { parseTranscribeRequest, segmentsToPages, transcribeLecture } from "./transcribe";

const UID = "11111111-1111-4111-8111-111111111111";
const PATH = `${UID}/lecture.webm`;

describe("parseTranscribeRequest", () => {
  it("accepts allowed audio types (codec params stripped) and defaults the language", () => {
    expect(parseTranscribeRequest({ path: PATH, mime: "audio/webm;codecs=opus" })).toEqual({ path: PATH, mime: "audio/webm", language: "az" });
    expect(parseTranscribeRequest({ path: PATH, mime: "audio/m4a", language: "tr" }).language).toBe("tr");
  });
  it("rejects other types and missing path", () => {
    expect(() => parseTranscribeRequest({ path: PATH, mime: "video/mp4" })).toThrow(/Unsupported/);
    expect(() => parseTranscribeRequest({ mime: "audio/wav" })).toThrow(/path/);
    expect(() => parseTranscribeRequest({ path: PATH, mime: "audio/aac" })).toThrow(/Unsupported/);
  });
});

describe("segmentsToPages", () => {
  it("labels sections with time ranges and caps the section count", () => {
    const segments = Array.from({ length: 400 }, (_, i) => ({ start: i * 10, end: i * 10 + 10, text: "x".repeat(600) }));
    const pages = segmentsToPages({ text: "", segments });
    expect(pages.length).toBeLessThanOrEqual(MAX_CLIENT_OCR_PAGES);
    expect(pages[0]!.page).toBe(1);
    expect(pages[0]!.text.startsWith("[00:00-")).toBe(true);
    expect(pages.map((p) => p.text).join("")).toContain("x".repeat(600));
  });
  it("falls back to untimed sections from plain text", () => {
    const pages = segmentsToPages({ text: "Salam. Bu mühazirədir. Sağ ol." });
    expect(pages).toEqual([{ page: 1, text: "Salam. Bu mühazirədir. Sağ ol." }]);
  });
});

describe("OpenAiCompatProvider.transcribe", () => {
  it("posts multipart to /audio/transcriptions with the ASR model and parses segments", async () => {
    const fetchFn = vi.fn(async (_u: string, init: RequestInit) => {
      const f = init.body as FormData;
      expect(f.get("model")).toBe("whisper-1");
      expect(f.get("language")).toBe("az");
      expect((f.get("file") as File).type).toBe("audio/webm");
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
      return new Response(JSON.stringify({ text: "salam", segments: [{ start: 0, end: 2.5, text: " salam " }, { start: "x" }] }), { status: 200 });
    });
    const p = new OpenAiCompatProvider({ apiKey: "k", asrModel: "whisper-1", baseUrl: "https://asr.test/v1/", fetch: fetchFn });
    const r = await p.transcribe(new Uint8Array([1, 2, 3]), "audio/webm", "az");
    expect(fetchFn.mock.calls[0]![0]).toBe("https://asr.test/v1/audio/transcriptions");
    expect(r).toEqual({ text: "salam", segments: [{ start: 0, end: 2.5, text: "salam" }] });
  });
  it("caps the provider timeout below the edge wall clock", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    const p = new OpenAiCompatProvider({ apiKey: "k", asrModel: "m", timeoutMs: 600_000, fetch: async () => new Response(JSON.stringify({ text: "a" })) });
    await p.transcribe(new Uint8Array(1), "audio/wav", "az");
    expect(spy).toHaveBeenCalledWith(140_000);
    spy.mockRestore();
  });
  it("throws ProviderNotConfiguredError without a model or env", async () => {
    await expect(new OpenAiCompatProvider({ apiKey: "k" }).transcribe(new Uint8Array(1), "audio/wav", "az")).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    await expect(createAsrFromEnv({ AI_ASR_API_KEY: "k" }).transcribe!(new Uint8Array(1), "audio/wav", "az")).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });
});

describe("transcribeLecture", () => {
  const repo = (plan: string) => ({ getPlan: async () => plan, bumpUsage: async () => 1, getUsage: async () => ({}) }) as never;
  const storage = (size: number) => ({ size: async () => size, read: vi.fn(async () => new Uint8Array(4)), remove: vi.fn(async () => {}) }) as never as import("./process").StorageReader & { remove: ReturnType<typeof vi.fn> };
  const req = { path: PATH, mime: "audio/webm", language: "az" };

  it("transcribes for PLUS and always deletes the staged audio", async () => {
    const st = storage(1000);
    const r = await transcribeLecture({ repo: repo("PLUS"), storage: st, asr: new FakeProvider() }, UID, req);
    expect(r.pages).toHaveLength(1);
    expect(st.remove).toHaveBeenCalledWith(PATH);
  });
  it("deletes the audio on oversize, FREE plan, and not-configured", async () => {
    for (const [plan, size, asr] of [["PLUS", 26 * 1024 * 1024, new FakeProvider()], ["FREE", 1000, new FakeProvider()], ["PLUS", 1000, createAsrFromEnv({})]] as const) {
      const st = storage(size);
      await expect(transcribeLecture({ repo: repo(plan), storage: st, asr }, UID, req)).rejects.toThrow();
      expect(st.remove).toHaveBeenCalledWith(PATH);
    }
  });
  it("meters a separate daily transcribe counter, refunds both on not-billed failure, denies past the cap", async () => {
    const bump = vi.fn(async (_u: string, k: string, _p: string, limit: number) => (limit > 0 ? 1 : null));
    const rel = vi.fn(async () => {});
    const r = { getPlan: async () => "PLUS", bumpUsage: bump, releaseUsage: rel, getUsage: async () => ({ aiMessagesToday: 0, docsThisMonth: 0 }) } as never;
    const bad = { name: "x", transcribe: async () => { throw new PipelineError("provider_network", "down", true, false); } } as never;
    await expect(transcribeLecture({ repo: r, storage: storage(1000), asr: bad }, UID, req)).rejects.toThrow();
    expect(bump.mock.calls.map((c) => [c[1], c[3]])).toEqual([["transcribe", 3], ["ai_message", 60]]);
    expect(rel.mock.calls.map((c: unknown[]) => c[1]).sort()).toEqual(["ai_message", "transcribe"]);
    const capped = { ...(r as object), bumpUsage: async (_u: string, k: string) => (k === "transcribe" ? null : 1) } as never;
    await expect(transcribeLecture({ repo: capped, storage: storage(1000), asr: new FakeProvider() }, UID, req)).rejects.toMatchObject({ reason: "transcriptions_exceeded" });
  });
  it("not-configured is checked before the audio is read", async () => {
    const st = storage(1000);
    await expect(transcribeLecture({ repo: repo("PLUS"), storage: st, asr: createAsrFromEnv({}) }, UID, req)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    expect((st as unknown as { read: ReturnType<typeof vi.fn> }).read).not.toHaveBeenCalled();
  });
  it("rejects another user's path before touching storage", async () => {
    const st = storage(1000);
    await expect(transcribeLecture({ repo: repo("PLUS"), storage: st, asr: new FakeProvider() }, UID, { ...req, path: `22222222-2222-4222-8222-222222222222/a.webm` })).rejects.toThrow(/storage path/);
    expect(st.remove).not.toHaveBeenCalled();
  });
});
