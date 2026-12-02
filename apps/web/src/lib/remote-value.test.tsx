// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { useRemoteValue } from "./remote-value";

const schema = z.object({ n: z.number() });
describe("useRemoteValue", () => {
  it("refuses updates while the load failed, and accepts them after a retry succeeds", async () => {
    let fail = true;
    const save = vi.fn(async () => {});
    const { result } = renderHook(() =>
      useRemoteValue({
        id: "u",
        schema,
        initial: { n: 0 },
        load: async () => {
          if (fail) throw new Error("x");
          return { n: 1 };
        },
        save,
      }),
    );
    await waitFor(() => expect(result.current.error).toBe("load"));
    let ok = true;
    act(() => {
      ok = result.current.update((v) => ({ n: v.n + 1 }));
    });
    expect(ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
    fail = false;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBeNull());
    act(() => {
      ok = result.current.update((v) => ({ n: v.n + 1 }));
    });
    expect(ok).toBe(true);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ n: 1 }, { n: 2 }));
  });
});
