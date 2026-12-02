import { describe, expect, it, vi } from "vitest";
import { MAX_OCR_PAGES, OcrCancelled, assemblePages, capPages, ocrLangString, runOcr } from "./ocr";

describe("browser OCR helpers", () => {
  it("language: az+eng default, plus tur/rus for those locales, no duplicates", () => {
    expect(ocrLangString("az")).toBe("aze+eng");
    expect(ocrLangString("en")).toBe("aze+eng");
    expect(ocrLangString("tr")).toBe("aze+eng+tur");
    expect(ocrLangString("ru")).toBe("aze+eng+rus");
  });
  it("caps at 40 pages and reports the skipped count", () => {
    const r = capPages(Array.from({ length: 55 }, (_, i) => i + 1));
    expect(r.run).toHaveLength(MAX_OCR_PAGES);
    expect(r.skipped).toBe(15);
  });
  it("assembles pages with their own numbers, drops blanks", () => {
    expect(assemblePages([{ page: 5, text: "b" }, { page: 2, text: "  " }, { page: 1, text: "a" }])).toEqual([{ page: 1, text: "a" }, { page: 5, text: "b" }]);
  });
  it("runOcr (mock engine): keeps page numbers, caps, reports progress", async () => {
    const recognize = vi.fn(async (b: Blob) => `t${await b.text()}`);
    const progress = vi.fn();
    const pages = Array.from({ length: 45 }, (_, i) => i + 3);
    const r = await runOcr({ pages, render: async (p) => new Blob([String(p)]), recognize, onProgress: progress });
    expect(r.ocrd).toBe(40);
    expect(r.skipped).toBe(5);
    expect(r.pages[0]).toEqual({ page: 3, text: "t3" });
    expect(recognize).toHaveBeenCalledTimes(40);
    expect(progress).toHaveBeenLastCalledWith(40, 40);
  });
  it("cancel stops before the next page", async () => {
    const ac = new AbortController();
    const recognize = vi.fn(async () => {
      ac.abort();
      return "x";
    });
    await expect(runOcr({ pages: [1, 2, 3], render: async () => new Blob(["x"]), recognize, signal: ac.signal })).rejects.toBeInstanceOf(OcrCancelled);
    expect(recognize).toHaveBeenCalledTimes(1);
  });
});
