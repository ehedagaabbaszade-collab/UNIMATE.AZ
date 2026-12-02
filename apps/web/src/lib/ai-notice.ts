const key = (uid: string) => `um.aiNotice.${uid}`;

/** One-time per-user (per-browser) AI notice: has this user already accepted it? Storage blocked = ask each time. */
export function aiNoticeSeen(uid: string): boolean {
  try {
    return window.localStorage.getItem(key(uid)) === "1";
  } catch {
    return false;
  }
}

export function markAiNoticeSeen(uid: string): void {
  try {
    window.localStorage.setItem(key(uid), "1");
  } catch {
    /* storage blocked: ask each time */
  }
}
