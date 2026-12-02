// Azerbaijani AI quality eval. Usage: node scripts/eval-az.mjs [--dry] [--judge] [--strict] [--limit N]
// Env (OpenAI-compatible): AI_BASE_URL, AI_API_KEY, AI_CHAT_MODEL. The key is never printed.
// Reuses the app's real prompts: PROMPT_TEMPLATES (packages/pipeline/src/generate.ts), wrapUntrusted (packages/core),
// and the rag SYSTEM_RULES (not exported, so read from packages/pipeline/src/rag.ts). Read-only: nothing there is edited.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { checkAzerbaijani, checkCitations, checkQuiz, checkSummary, coverage, forbidden, splitPages, validateCase } from "../evals/az/checks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : Infinity;
const QUIZ_COUNT = 5;

const cases = fs.readFileSync(path.join(root, "evals/az/cases.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

// ---- dataset validation
const problems = [];
const ids = new Set();
for (const c of cases) {
  if (ids.has(c.id)) problems.push(`${c.id}: duplicate id`);
  ids.add(c.id);
  problems.push(...validateCase(c));
}
const byTask = (t) => cases.filter((c) => c.task === t).length;
const counts = `summarize=${byTask("summarize")} quiz=${byTask("quiz")} cite=${byTask("cite")} total=${cases.length}`;
if (cases.length < 24 || cases.length > 30) problems.push(`case count ${cases.length} outside 24-30`);
if (flag("--dry")) {
  if (problems.length) {
    console.error(`Dataset INVALID (${counts}):\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`Dataset OK (${counts})`);
  process.exit(0);
}
if (problems.length) {
  console.error(`Dataset invalid, run --dry:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}

const { AI_BASE_URL, AI_API_KEY, AI_CHAT_MODEL } = process.env;
if (!AI_BASE_URL || !AI_API_KEY || !AI_CHAT_MODEL) {
  console.error("Set AI_BASE_URL, AI_API_KEY and AI_CHAT_MODEL (or use --dry to only validate the dataset).");
  process.exit(flag("--strict") ? 1 : 0);
}

// ---- load the app's prompt builders (bundle TS on the fly into the temp dir)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "eval-az-"));
const outfile = path.join(tmp, "prompts.mjs");
await build({
  stdin: {
    contents: `export { PROMPT_TEMPLATES } from "./packages/pipeline/src/generate"; export { wrapUntrusted } from "./packages/core/src/ai/fence"; export { LANGUAGE_NAMES } from "./packages/pipeline/src/languages";`,
    resolveDir: root,
    sourcefile: "entry.ts",
  },
  bundle: true, platform: "node", format: "esm", outfile, logLevel: "silent",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const { PROMPT_TEMPLATES, wrapUntrusted, LANGUAGE_NAMES } = await import(pathToFileURL(outfile).href);
const ragSrc = fs.readFileSync(path.join(root, "packages/pipeline/src/rag.ts"), "utf8");
const SYSTEM_RULES = ragSrc.match(/const SYSTEM_RULES =([\s\S]*?);\r?\n/)?.[1].match(/"([^"]*)"/g)?.map((s) => s.slice(1, -1)).join("");
if (!SYSTEM_RULES) throw new Error("could not read SYSTEM_RULES from rag.ts");
const render = (t, v) => t.replace(/\{\{(\w+)\}\}/g, (_, k) => String(v[k] ?? ""));

async function chat(system, prompt, maxTokens = 4096) {
  const r = await fetch(`${AI_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${AI_API_KEY}` },
    body: JSON.stringify({ model: AI_CHAT_MODEL, temperature: 0, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} from model endpoint`);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? "";
}

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function runCase(c) {
  const lang = LANGUAGE_NAMES.az;
  let text, output, extra = [];
  if (c.task === "cite") {
    const pages = splitPages(c.source);
    const pageById = new Map(pages.map((p, i) => [uuid(i + 1), p.page]));
    // Same excerpt format as rag.ts formatContext: "[id] (page N)\ntext"
    const ctx = pages.map((p, i) => `[${uuid(i + 1)}] (page ${p.page})\n${p.text}`).join("\n\n");
    const f = wrapUntrusted(ctx);
    output = await chat(`${SYSTEM_RULES} Write the answer in ${lang}.\n${f.notice}`, `${f.fenced}\n\nQuestion: ${c.question}`, 1024);
    const cit = checkCitations(output, pageById, c.expected.answer_page);
    extra = cit.issues;
    text = output.replace(/\[[0-9a-f-]{36}\]/gi, "");
  } else {
    const name = c.task === "summarize" ? "summary.short" : "quiz.mcq";
    const f = wrapUntrusted(c.source);
    output = await chat(`${render(PROMPT_TEMPLATES[name], { language: lang, count: QUIZ_COUNT })}\n${f.notice}`, f.fenced);
    const r = c.task === "summarize" ? checkSummary(output) : checkQuiz(output, { source: c.source, count: QUIZ_COUNT });
    extra = r.issues;
    text = r.text;
  }
  const failures = [...extra];
  if (text) {
    const l = checkAzerbaijani(text);
    if (!l.ok) failures.push(`language: ${l.reasons.join("; ")}`);
    const cov = coverage(text, c.expected.must_include);
    const need = c.task === "quiz" ? 0.5 : 0.6;
    if (cov.ratio < need) failures.push(`must_include coverage ${(cov.ratio * 100) | 0}% < ${need * 100}% (missing: ${cov.missing.join(", ")})`);
    const bad = forbidden(text, c.expected.must_not_include);
    if (bad.length) failures.push(`must_not_include present: ${bad.join(", ")}`);
  } else if (!failures.length) failures.push("empty output");
  let judge;
  if (flag("--judge")) {
    try {
      const j = await chat(
        "You are a strict grader. Score the ANSWER for faithfulness to the SOURCE from 1 to 5: 5 = every claim supported by the source and nothing invented; 4 = minor imprecision; 3 = one unsupported claim; 2 = several unsupported or wrong claims; 1 = mostly invented or contradicts the source. Reply with ONLY JSON: {\"score\": number, \"reason\": string}.",
        `SOURCE:\n${c.source}\n\nANSWER:\n${text || output}`, 300);
      judge = JSON.parse(j.slice(j.indexOf("{"), j.lastIndexOf("}") + 1));
      if (!(judge.score >= 4)) failures.push(`judge faithfulness ${judge.score}/5: ${String(judge.reason).slice(0, 160)}`);
    } catch (e) {
      failures.push(`judge error: ${e.message}`);
    }
  }
  return { id: c.id, task: c.task, pass: failures.length === 0, failures, judge: judge?.score };
}

const results = [];
for (const c of cases.slice(0, limit)) {
  try { results.push(await runCase(c)); } catch (e) { results.push({ id: c.id, task: c.task, pass: false, failures: [`error: ${e.message}`] }); }
  process.stderr.write(results.at(-1).pass ? "." : "F");
}
process.stderr.write("\n");

const date = new Date().toISOString().slice(0, 10);
const rate = (rs) => (rs.length ? `${rs.filter((r) => r.pass).length}/${rs.length} (${Math.round((100 * rs.filter((r) => r.pass).length) / rs.length)}%)` : "-");
const md = [
  `# AZ eval report ${date}`, "",
  `Model: \`${AI_CHAT_MODEL}\` (the score reflects this model, not the product in general). Judge: ${flag("--judge") ? "on" : "off"}.`, "",
  "| Task | Pass |", "|---|---|",
  ...["summarize", "quiz", "cite"].map((t) => `| ${t} | ${rate(results.filter((r) => r.task === t))} |`),
  `| **all** | ${rate(results)} |`, "",
  "## Failures", "",
  ...(results.filter((r) => !r.pass).flatMap((r) => [`- **${r.id}** (${r.task})`, ...r.failures.map((f) => `  - ${f}`)]) || []),
];
if (!results.some((r) => !r.pass)) md.push("None.");
const out = path.join(root, `evals/az/report-${date}.md`);
fs.writeFileSync(out, md.join("\n") + "\n");
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Report: ${out}\nAll: ${rate(results)}`);
process.exit(flag("--strict") && results.some((r) => !r.pass) ? 1 : 0);
