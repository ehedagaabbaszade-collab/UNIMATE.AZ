// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { LocalFilesUnsupportedError, existsLocal, localUsage, purgeLocalFiles, readLocal, removeLocal, saveLocal } from "./local-files";

const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const notFound = () => new DOMException("nf", "NotFoundError");
/** Minimal in-memory OPFS. */
function fakeOpfs() {
  const mkDir = (): any => {
    const dirs = new Map<string, any>();
    const files = new Map<string, Blob>();
    return {
      kind: "directory",
      async getDirectoryHandle(n: string, o?: { create?: boolean }) {
        if (!dirs.has(n)) {
          if (!o?.create) throw notFound();
          dirs.set(n, mkDir());
        }
        return dirs.get(n);
      },
      async getFileHandle(n: string, o?: { create?: boolean }) {
        if (!files.has(n)) {
          if (!o?.create) throw notFound();
          files.set(n, new Blob([]));
        }
        return {
          kind: "file",
          getFile: async () => new File([files.get(n)!], n),
          createWritable: async () => ({ write: async (b: Blob) => void files.set(n, b), close: async () => {}, abort: async () => {} }),
        };
      },
      async removeEntry(n: string) {
        if (dirs.delete(n)) return;
        if (!files.delete(n)) throw notFound();
      },
      async *entries() {
        for (const n of files.keys()) yield [n, await this.getFileHandle(n)] as const;
      },
    };
  };
  return mkDir();
}
const install = (storage: unknown) => Object.defineProperty(navigator, "storage", { value: storage, configurable: true });
afterEach(() => install(undefined));

describe("web local files (OPFS)", () => {
  it("saves, reads, reports usage and removes", async () => {
    const root = fakeOpfs();
    install({ getDirectory: async () => root, estimate: async () => ({ quota: 1000, usage: 400 }) });
    expect(await localUsage(U1)).toMatchObject({ files: 0, bytes: 0, freeBytes: 600 });
    expect(await existsLocal(U1, "d1")).toBe(false);
    await saveLocal(U1, "d1", new Blob(["hello"]));
    await saveLocal(U1, "d2", new Blob(["xy"]));
    expect(await existsLocal(U1, "d1")).toBe(true);
    expect(await (await readLocal(U1, "d1"))!.text()).toBe("hello");
    expect(await localUsage(U1)).toMatchObject({ files: 2, bytes: 7, ids: ["d1", "d2"] });
    await removeLocal(U1, "d1");
    await removeLocal(U1, "d1"); // idempotent
    expect(await readLocal(U1, "d1")).toBeNull();
  });
  it("keeps accounts separate and purges one account's folder", async () => {
    const root = fakeOpfs();
    install({ getDirectory: async () => root, estimate: async () => ({}) });
    await saveLocal(U1, "d1", new Blob(["a"]));
    await saveLocal(U2, "d2", new Blob(["b"]));
    expect((await localUsage(U1)).ids).toEqual(["d1"]);
    expect(await readLocal(U1, "d2")).toBeNull();
    await purgeLocalFiles(U1);
    expect((await localUsage(U1)).ids).toEqual([]);
    expect((await localUsage(U2)).ids).toEqual(["d2"]);
  });
  it("throws a clear error when OPFS is unsupported", async () => {
    install({});
    await expect(saveLocal(U1, "d1", new Blob(["x"]))).rejects.toBeInstanceOf(LocalFilesUnsupportedError);
  });
});
