import { describe, expect, it, vi } from "vitest";
import { AZ_100_SCALE, weightedGpa } from "../planner/gpa";
import { diffById, gpaHistory, importLocalOnce, isUuid, newUuid, type GpaTerm } from "./finance";

const term = (label: string, createdAt: string, gpa: number | null, totalCredits: number): GpaTerm => ({ id: label, label, scaleId: "az-100-default", gpa, totalCredits, createdAt, courses: [] });

describe("gpaHistory (Azerbaijani 100-point scale)", () => {
  it("accumulates a credit-weighted cumulative GPA in time order", () => {
    const t1 = weightedGpa([{ credits: 6, score: 95 }, { credits: 4, score: 75 }], AZ_100_SCALE); // (24+8)/10 = 3.2
    const t2 = weightedGpa([{ credits: 5, score: 85 }, { credits: 5, score: 55 }], AZ_100_SCALE); // (15+2.5)/10 = 1.75
    expect(t1.gpa).toBe(3.2);
    expect(t2.gpa).toBe(1.75);
    const h = gpaHistory([term("T2", "2026-06-01", t2.gpa, 10), term("T1", "2026-01-01", t1.gpa, 10)]);
    expect(h.map((x) => x.label)).toEqual(["T1", "T2"]);
    expect(h.map((x) => x.cumulative)).toEqual([3.2, 2.475]);
  });
  it("skips terms without a GPA", () => {
    expect(gpaHistory([term("A", "1", null, 0), term("B", "2", 4, 3)]).map((x) => x.cumulative)).toEqual([null, 4]);
  });
  it("uses the A/B/C/D/E/F boundaries of the default scale", () => {
    const pts = (s: number) => weightedGpa([{ credits: 1, score: s }], AZ_100_SCALE).gpa;
    expect([91, 90, 81, 80, 71, 70, 61, 60, 51, 50].map(pts)).toEqual([4, 3, 3, 2, 2, 1, 1, 0.5, 0.5, 0]);
  });
});

describe("diffById", () => {
  it("reports changed, added and removed rows", () => {
    const d = diffById([{ id: "a", v: 1 }, { id: "b", v: 1 }, { id: "c", v: 1 }], [{ id: "a", v: 1 }, { id: "b", v: 2 }, { id: "d", v: 1 }]);
    expect(d.upsert.map((x) => x.id)).toEqual(["b", "d"]);
    expect(d.remove).toEqual(["c"]);
  });
});

describe("newUuid", () => {
  it("makes valid ids", () => expect(isUuid(newUuid())).toBe(true));
});

describe("importLocalOnce", () => {
  const mk = (over: Partial<Parameters<typeof importLocalOnce<string[]>>[0]> = {}) => ({
    readLocal: vi.fn(async () => ["local"] as string[] | null),
    fetchServer: vi.fn(async () => [] as string[]),
    isEmpty: (v: string[]) => v.length === 0,
    upload: vi.fn(async (v: string[]) => v),
    markMigrated: vi.fn(async () => {}),
    ...over,
  });
  it("uploads local data when the server is empty, then marks migrated", async () => {
    const o = mk();
    expect(await importLocalOnce(o)).toEqual(["local"]);
    expect(o.upload).toHaveBeenCalledWith(["local"]);
    expect(o.markMigrated).toHaveBeenCalledTimes(1);
  });
  it("keeps server data and does not upload when the server already has rows", async () => {
    const o = mk({ fetchServer: vi.fn(async () => ["server"]) });
    expect(await importLocalOnce(o)).toEqual(["server"]);
    expect(o.upload).not.toHaveBeenCalled();
    expect(o.markMigrated).toHaveBeenCalledTimes(1);
  });
  it("does nothing without local data", async () => {
    const o = mk({ readLocal: vi.fn(async () => null) });
    expect(await importLocalOnce(o)).toEqual([]);
    expect(o.upload).not.toHaveBeenCalled();
    expect(o.markMigrated).not.toHaveBeenCalled();
  });
  it("reconcile runs when the server has rows and a local copy exists", async () => {
    const o = mk({ fetchServer: vi.fn(async () => ["server"]), reconcile: vi.fn(async (s: string[], l: string[]) => [...s, ...l]) });
    expect(await importLocalOnce(o)).toEqual(["server", "local"]);
    expect(o.markMigrated).toHaveBeenCalledTimes(1);
  });
  it("a failed upload throws and never marks the local copy migrated", async () => {
    const o = mk({ upload: vi.fn(async () => { throw new Error("offline"); }) });
    await expect(importLocalOnce(o)).rejects.toThrow("offline");
    expect(o.markMigrated).not.toHaveBeenCalled();
  });
});
