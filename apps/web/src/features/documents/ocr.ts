/** Browser-side OCR for scanned PDFs and photos (runs before upload; the server stores the text under the real page numbers). */
export const MAX_OCR_PAGES = 40;
export interface OcrPage {
  page: number;
  text: string;
}
const TESS: Record<string, string> = { az: "aze", en: "eng", tr: "tur", ru: "rus" };

/** Azerbaijani (Latin) + English always, plus the UI locale's language. 'aze_cyrl' is not needed by default. */
export function ocrLangString(locale: string): string {
  return [...new Set(["az", "en", locale.toLowerCase()].map((l) => TESS[l]).filter((c): c is string => !!c))].join("+");
}

/** Pages to OCR (first MAX_OCR_PAGES) and how many are left out, so the UI can say so. */
export function capPages(pages: number[], max = MAX_OCR_PAGES): { run: number[]; skipped: number } {
  return { run: pages.slice(0, max), skipped: Math.max(0, pages.length - max) };
}

/** Keeps each page's own number (citations say "s. N"); blank results are dropped. */
export function assemblePages(results: OcrPage[]): OcrPage[] {
  return results.filter((r) => r.text.trim().length > 0).sort((a, b) => a.page - b.page);
}

export class OcrCancelled extends Error {}

export async function runOcr(opts: {
  pages: number[];
  render: (page: number) => Promise<Blob>;
  recognize: (img: Blob) => Promise<string>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<{ pages: OcrPage[]; ocrd: number; skipped: number }> {
  const { run, skipped } = capPages(opts.pages);
  const out: OcrPage[] = [];
  for (const [i, page] of run.entries()) {
    if (opts.signal?.aborted) throw new OcrCancelled();
    opts.onProgress?.(i, run.length);
    out.push({ page, text: await opts.recognize(await opts.render(page)) });
  }
  opts.onProgress?.(run.length, run.length);
  return { pages: assemblePages(out), ocrd: run.length, skipped };
}

/** Same-origin assets (scripts/copy-ocr-assets.mjs + public/ocr/lang); no CDN so the strict CSP holds. */
const OCR_PATHS = { workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang", workerBlobURL: false };

type TesseractWorker = { recognize(img: Blob): Promise<{ data: { text: string } }>; terminate(): Promise<unknown> };

/** Real engines (tesseract.js Web Worker + pdf.js canvas). Not unit-tested: needs a browser and ~MBs of traineddata. */
export async function ocrWithBrowser(opts: { file: File; locale: string; signal?: AbortSignal; onProgress?: (done: number, total: number) => void }) {
  const { createWorker } = await import("tesseract.js");
  let worker: TesseractWorker | undefined; // created on first use: text PDFs never download traineddata
  try {
    const recognize = async (img: Blob) => {
      worker ??= (await createWorker(ocrLangString(opts.locale), 1, OCR_PATHS)) as TesseractWorker;
      return (await worker.recognize(img)).data.text;
    };
    if (opts.file.type !== "application/pdf") {
      return await runOcr({ pages: [1], render: async () => opts.file, recognize, ...pick(opts) });
    }
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(await opts.file.arrayBuffer()));
    const { text } = await extractText(pdf, { mergePages: false });
    const blank = text.flatMap((t, i) => (t.trim().length === 0 ? [i + 1] : []));
    const render = async (n: number) => {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("render"))), "image/png"));
    };
    return await runOcr({ pages: blank, render, recognize, ...pick(opts) });
  } finally {
    await worker?.terminate();
  }
}
const pick = (o: { signal?: AbortSignal; onProgress?: (d: number, t: number) => void }) => ({
  ...(o.signal ? { signal: o.signal } : {}),
  ...(o.onProgress ? { onProgress: o.onProgress } : {}),
});
