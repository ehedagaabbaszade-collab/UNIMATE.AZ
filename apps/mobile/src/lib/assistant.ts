import { AGENT_MODES, MEMORY_CATEGORIES, type MemoryCategory } from "@unimate/core";
import { z } from "zod";

/** The server accepts at most 20 history turns of up to 4000 chars each. */
export const ASSISTANT_TURNS = 20;
const MAX_CHARS = 4000;

const memoryItem = z.object({ category: z.enum(MEMORY_CATEGORIES), content: z.string() });
export type MemoryItem = z.infer<typeof memoryItem>;

export const assistantReplySchema = z.object({ reply: z.string(), memoryAdded: z.array(memoryItem).default([]) });

/** Row of ai_memory_list(). */
export const memoryRowSchema = z.object({ id: z.string().uuid(), category: z.enum(MEMORY_CATEGORIES), content: z.string(), source: z.enum(["user", "assistant"]) });
export type MemoryRow = z.infer<typeof memoryRowSchema>;
export const memoryListSchema = z.array(memoryRowSchema);

/** Chat persisted on the device only (never on a server). */
export const chatStoreSchema = z.object({
  mode: z.enum(AGENT_MODES),
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "assistant"]), content: z.string(), remembered: z.array(memoryItem).optional() })).max(200),
});
export type ChatStore = z.infer<typeof chatStoreSchema>;
export type ChatMsg = ChatStore["messages"][number];
export const EMPTY_CHAT: ChatStore = { mode: "general", messages: [] };

export const assistantKey = (uid: string) => `um.assistant.${uid}`;

/** Last 20 turns, trimmed to the server limit. */
export const historyTurns = (messages: readonly ChatMsg[]) => messages.slice(-ASSISTANT_TURNS).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));

/** The edge reply has no row id, so undo finds the assistant-made row with the same text. */
export const findMemoryId = (rows: readonly MemoryRow[], item: MemoryItem): string | null => rows.find((r) => r.source === "assistant" && r.category === item.category && r.content === item.content)?.id ?? null;

export const groupMemories = (rows: readonly MemoryRow[]): { category: MemoryCategory; items: MemoryRow[] }[] =>
  MEMORY_CATEGORIES.map((category) => ({ category, items: rows.filter((r) => r.category === category) })).filter((g) => g.items.length > 0);
