// Copies the tesseract.js worker + wasm cores into public/ocr so OCR runs same-origin (strict CSP, no CDN).
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
const require = createRequire(import.meta.url);
const out = new URL("../public/ocr/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
mkdirSync(join(out, "core"), { recursive: true });
const tess = dirname(require.resolve("tesseract.js/package.json"));
const core = dirname(require.resolve("tesseract.js-core/package.json"));
copyFileSync(join(tess, "dist/worker.min.js"), join(out, "worker.min.js"));
// LSTM cores with the wasm embedded (*.wasm.js): the only variants createWorker's default engine loads.
for (const f of readdirSync(core)) if (/-lstm\.wasm\.js$/.test(f)) copyFileSync(join(core, f), join(out, "core", f));
