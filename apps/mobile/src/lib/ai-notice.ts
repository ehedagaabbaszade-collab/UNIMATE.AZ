import { kv } from "./storage";

const key = (uid: string) => `um.aiNotice.${uid}`;

export const aiNoticeSeen = async (uid: string): Promise<boolean> => (await kv.getItem(key(uid)).catch(() => null)) === "1";
export const markAiNoticeSeen = (uid: string): Promise<void> => kv.setItem(key(uid), "1").catch(() => {});
