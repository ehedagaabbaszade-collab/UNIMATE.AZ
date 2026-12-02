import { describe, expect, it } from "vitest";
import { ASSISTANT_TURNS, assistantReplySchema, chatStoreSchema, findMemoryId, groupMemories, historyTurns, type ChatMsg, type MemoryRow } from "./assistant";

const id = "11111111-1111-4111-8111-111111111111";
const row = (o: Partial<MemoryRow>): MemoryRow => ({ id, category: "goals", content: "x", source: "assistant", ...o });

describe("assistant helpers", () => {
  it("sends only the last 20 turns", () => {
    const msgs: ChatMsg[] = Array.from({ length: 30 }, (_, i) => ({ id: `${i}`, role: i % 2 ? "assistant" : "user", content: `m${i}` }));
    const h = historyTurns(msgs);
    expect(h).toHaveLength(ASSISTANT_TURNS);
    expect(h[0]).toEqual({ role: "user", content: "m10" });
  });
  it("defaults memoryAdded and rejects bad replies", () => {
    expect(assistantReplySchema.parse({ reply: "hi" }).memoryAdded).toEqual([]);
    expect(assistantReplySchema.safeParse({ reply: "hi", memoryAdded: [{ category: "nope", content: "x" }] }).success).toBe(false);
  });
  it("undo only matches the assistant-made row with the same text", () => {
    expect(findMemoryId([row({ source: "user" })], { category: "goals", content: "x" })).toBeNull();
    expect(findMemoryId([row({})], { category: "goals", content: "x" })).toBe(id);
  });
  it("groups by category in display order and skips empty groups", () => {
    const g = groupMemories([row({ category: "other" }), row({ category: "courses" })]);
    expect(g.map((x) => x.category)).toEqual(["courses", "other"]);
  });
  it("validates stored chats", () => {
    expect(chatStoreSchema.safeParse({ mode: "tutor", messages: [] }).success).toBe(true);
    expect(chatStoreSchema.safeParse({ mode: "x", messages: [] }).success).toBe(false);
  });
});
