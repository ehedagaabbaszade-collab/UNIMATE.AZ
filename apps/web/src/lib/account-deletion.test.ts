import { describe, expect, it, vi } from "vitest";
import { requestDeletion } from "./account-deletion";

describe("requestDeletion", () => {
  it("purges local files after the server accepts", async () => {
    const purge = vi.fn();
    expect(await requestDeletion(async () => ({ error: null }), "u1", purge)).toBe(true);
    expect(purge).toHaveBeenCalledWith("u1");
  });
  it("does not purge when the server rejects", async () => {
    const purge = vi.fn();
    expect(await requestDeletion(async () => ({ error: new Error("x") }), "u1", purge)).toBe(false);
    expect(purge).not.toHaveBeenCalled();
  });
  it("still succeeds when purge throws", async () => {
    expect(await requestDeletion(async () => ({ error: null }), "u1", () => { throw new Error("fs"); })).toBe(true);
  });
});
