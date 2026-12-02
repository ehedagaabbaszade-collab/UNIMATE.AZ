import { beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), dirExists: false }));
vi.mock("expo-file-system", () => {
  class File {
    name: string;
    constructor(public dir: { path: string }, name?: string) {
      this.name = name ?? "";
    }
    get uri() {
      return `file:///files/${this.name}`;
    }
    get exists() {
      return fs.files.has(this.name);
    }
    get size() {
      return fs.files.get(this.name)?.length ?? 0;
    }
    write(b: Uint8Array) {
      fs.files.set(this.name, b);
    }
    delete() {
      fs.files.delete(this.name);
    }
    async arrayBuffer() {
      return fs.files.get(this.name)!.buffer;
    }
  }
  class Directory {
    constructor(..._a: unknown[]) {}
    get path() {
      return "files";
    }
    get exists() {
      return fs.dirExists;
    }
    create() {
      fs.dirExists = true;
    }
    list() {
      return [...fs.files.keys()].map((n) => new File(this, n));
    }
  }
  return { File, Directory, Paths: { document: {}, availableDiskSpace: 5000 } };
});
import { existsLocal, localUri, localUsage, readLocal, removeLocal, saveLocal } from "./local-files";

beforeEach(() => {
  fs.files.clear();
  fs.dirExists = false;
});

const U1 = "00000000-0000-4000-8000-000000000001";

describe("mobile local files", () => {
  it("saves, finds by document id regardless of extension, reports usage and removes", async () => {
    expect(existsLocal(U1, "a")).toBe(false);
    expect(localUsage(U1)).toMatchObject({ files: 0, bytes: 0, freeBytes: 5000 });
    await saveLocal(U1, "a", "pdf", new Uint8Array([1, 2, 3]));
    await saveLocal(U1, "b", "docx", new Uint8Array([4]).buffer);
    expect(existsLocal(U1, "a")).toBe(true);
    expect(localUri(U1, "a")).toBe("file:///files/a.pdf");
    expect(new Uint8Array((await readLocal(U1, "a"))!)).toEqual(new Uint8Array([1, 2, 3]));
    expect(localUsage(U1)).toMatchObject({ files: 2, bytes: 4, ids: ["a", "b"] });
    removeLocal(U1, "a");
    expect(existsLocal(U1, "a")).toBe(false);
    expect(await readLocal(U1, "a")).toBeNull();
  });
});
