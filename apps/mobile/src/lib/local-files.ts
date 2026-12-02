import { Directory, File, Paths } from "expo-file-system";

/** User originals live only here (app-private documentDirectory/files/<uid>/<documentId>.<ext>); the cloud copy is transient staging. One folder per account. */
const UID = /^[0-9a-f-]{36}$/i;
const dir = (uid: string) => {
  if (!UID.test(uid)) throw new Error("invalid user id");
  return new Directory(Paths.document, "files", uid);
};

/** Deletes every original of one account on this device (call once an account deletion is confirmed). */
export const purgeLocalFiles = (uid: string): void => {
  const d = dir(uid);
  if (d.exists) d.delete();
};

const find = (uid: string, docId: string): File | null => {
  const d = dir(uid);
  if (!d.exists) return null;
  const f = d.list().find((e): e is File => e instanceof File && e.name.startsWith(`${docId}.`));
  return f ?? null;
};

export async function saveLocal(uid: string, docId: string, ext: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
  dir(uid).create({ intermediates: true, idempotent: true });
  const f = new File(dir(uid), `${docId}.${ext}`);
  if (f.exists) f.delete();
  f.write(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

export const existsLocal = (uid: string, docId: string): boolean => find(uid, docId) !== null;
/** Bytes of the stored original, or null when it is not on this device. */
export const readLocal = async (uid: string, docId: string): Promise<ArrayBuffer | null> => (await find(uid, docId)?.arrayBuffer()) ?? null;
/** file:// uri for sharing/opening, or null. */
export const localUri = (uid: string, docId: string): string | null => find(uid, docId)?.uri ?? null;
export const removeLocal = (uid: string, docId: string): void => {
  const f = find(uid, docId);
  if (f) f.delete();
};

export interface LocalUsage {
  files: number;
  bytes: number;
  /** null when the OS does not report free space */
  freeBytes: number | null;
  /** document ids with a stored original */
  ids: string[];
}
export function localUsage(uid: string): LocalUsage {
  const d = dir(uid);
  const files = d.exists ? d.list().filter((e): e is File => e instanceof File) : [];
  let free: number | null = null;
  try {
    free = Paths.availableDiskSpace;
  } catch {
    /* not reported */
  }
  return { files: files.length, bytes: files.reduce((n, f) => n + (f.size ?? 0), 0), freeBytes: free, ids: files.map((f) => f.name.split(".")[0]!) };
}
