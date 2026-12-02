/**
 * User originals live only in this browser's Origin Private File System (`<uid>/<documentId>`); the cloud copy is
 * transient staging. OPFS is per-origin and per-browser-profile, so a file is "on another device" elsewhere.
 * shortcut: no ext in the name (type comes from the documents row); clearing site data deletes the originals.
 */
export class LocalFilesUnsupportedError extends Error {
  constructor() {
    super("local_files_unsupported");
    this.name = "LocalFilesUnsupportedError";
  }
}

export const localFilesSupported = (): boolean => typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";

async function dir(uid: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (!localFilesSupported()) throw new LocalFilesUnsupportedError();
  if (!/^[0-9a-f-]{36}$/i.test(uid)) throw new Error("invalid user id"); // one folder per account
  const root = await navigator.storage.getDirectory();
  try {
    return await root.getDirectoryHandle(uid, { create });
  } catch (e) {
    if (!create && e instanceof DOMException && e.name === "NotFoundError") return null;
    throw e;
  }
}

export async function saveLocal(uid: string, docId: string, file: Blob): Promise<void> {
  const h = await (await dir(uid, true))!.getFileHandle(docId, { create: true });
  const w = await h.createWritable();
  try {
    await w.write(file);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

/** The stored original, or null when it is not in this browser. */
export async function readLocal(uid: string, docId: string): Promise<File | null> {
  const d = await dir(uid, false);
  if (!d) return null;
  try {
    return await (await d.getFileHandle(docId)).getFile();
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotFoundError") return null;
    throw e;
  }
}

export const existsLocal = async (uid: string, docId: string): Promise<boolean> => (await readLocal(uid, docId)) !== null;

export async function removeLocal(uid: string, docId: string): Promise<void> {
  const d = await dir(uid, false);
  if (!d) return;
  await d.removeEntry(docId).catch((e) => {
    if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
  });
}

/** Deletes every original of one account in this browser (call once an account deletion is confirmed). */
export async function purgeLocalFiles(uid: string): Promise<void> {
  if (!localFilesSupported()) return;
  if (!/^[0-9a-f-]{36}$/i.test(uid)) throw new Error("invalid user id");
  await (await navigator.storage.getDirectory()).removeEntry(uid, { recursive: true }).catch((e) => {
    if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
  });
}

export interface LocalUsage {
  files: number;
  bytes: number;
  /** quota - usage for the whole origin; null when the browser does not report it */
  freeBytes: number | null;
  ids: string[];
}
export async function localUsage(uid: string): Promise<LocalUsage> {
  const d = await dir(uid, false);
  const ids: string[] = [];
  let bytes = 0;
  if (d) {
    for await (const [name, h] of d.entries()) {
      if (h.kind !== "file") continue;
      ids.push(name);
      bytes += (await (h as FileSystemFileHandle).getFile()).size;
    }
  }
  const est = await navigator.storage.estimate?.().catch(() => undefined);
  return { files: ids.length, bytes, freeBytes: est?.quota != null && est.usage != null ? Math.max(0, est.quota - est.usage) : null, ids };
}
