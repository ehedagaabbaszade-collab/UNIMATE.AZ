// Deterministic checkers for the Azerbaijani eval (pure functions, no network). Heuristics, not proofs.
export const lc = (s) => String(s).replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
const AZ_STOP = ["və", "ilə", "bir", "bu", "üçün", "olan", "də", "da", "ki", "ən", "çox", "isə", "kimi", "olur", "edir", "görə", "daha", "həm", "yəni", "olaraq", "onun", "hər"];
const words = (t) => lc(t).match(/[a-zəğıöüçşʼ0-9]+/g) ?? [];

/** Is `text` Azerbaijani (Latin)? Heuristics: stopword density, ə presence, no Cyrillic, no Turkish-only function words. */
export function checkAzerbaijani(text) {
  const w = words(text);
  const reasons = [];
  if (w.length < 5) return { ok: false, reasons: ["too short to judge"] };
  const cyr = (String(text).match(/[Ѐ-ӿ]/g) ?? []).length / Math.max(1, String(text).length);
  if (cyr > 0.05) reasons.push("Cyrillic text (Russian?)");
  const stop = w.filter((x) => AZ_STOP.includes(x)).length / w.length;
  if (stop < 0.04) reasons.push(`few Azerbaijani function words (${(stop * 100).toFixed(1)}%)`);
  if (w.length >= 25 && !/ə/i.test(text)) reasons.push("no 'ə' in a long text");
  const tr = w.filter((x) => ["ve", "için", "olarak", "değil", "ancak", "veya", "çok", "gibi", "çünkü", "mı", "mi", "yok"].includes(x));
  if (tr.length >= 2 || (tr.length >= 1 && stop < 0.04)) reasons.push(`Turkish-only words: ${[...new Set(tr)].join(", ")}`);
  return { ok: reasons.length === 0, reasons };
}

const alt = (term) => String(term).split("|").map(lc);
/** must_include: each entry may list alternatives with "|". Returns coverage and the missing entries. */
export function coverage(text, mustInclude) {
  const t = lc(text);
  const missing = mustInclude.filter((m) => !alt(m).some((a) => t.includes(a)));
  return { ratio: mustInclude.length ? (mustInclude.length - missing.length) / mustInclude.length : 1, missing };
}
export const forbidden = (text, mustNot = []) => mustNot.filter((m) => alt(m).some((a) => lc(text).includes(a)));

/** Extracts the first JSON object from model text (tolerates code fences / prose). */
export function parseJson(text) {
  const s = String(text).replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object");
  return JSON.parse(s.slice(a, b + 1));
}

/** Is `phrase` supported by `source`? Numbers must match exactly; words match by 5-char stem (Azerbaijani suffixes); >=60% of content tokens. */
export function supportedBy(phrase, source) {
  const src = lc(source);
  const toks = words(phrase).filter((x) => x.length >= 4 || /\d/.test(x));
  if (!toks.length) return true;
  const hit = toks.filter((x) => (/\d/.test(x) ? src.includes(x) : src.includes(x.slice(0, 5)))).length;
  return hit / toks.length >= 0.6;
}

export function checkQuiz(raw, { source, count }) {
  const issues = [];
  let q;
  try {
    q = parseJson(raw);
  } catch (e) {
    return { ok: false, issues: [`invalid JSON: ${e.message}`], text: "" };
  }
  const qs = q?.questions;
  if (!Array.isArray(qs)) return { ok: false, issues: ["no questions array"], text: "" };
  if (qs.length !== count) issues.push(`expected ${count} questions, got ${qs.length}`);
  const text = [];
  qs.forEach((x, i) => {
    const ok = x && typeof x.prompt === "string" && Array.isArray(x.options) && x.options.length === 4 && x.options.every((o) => typeof o === "string") && Number.isInteger(x.answer_index) && x.answer_index >= 0 && x.answer_index <= 3 && typeof x.explanation === "string";
    if (!ok) return issues.push(`q${i + 1}: schema (prompt/options[4]/answer_index/explanation)`);
    text.push(x.prompt, ...x.options, x.explanation);
    if (new Set(x.options.map(lc)).size !== 4) issues.push(`q${i + 1}: duplicate options`);
    if (!supportedBy(x.options[x.answer_index], source) && !supportedBy(x.explanation, source)) issues.push(`q${i + 1}: correct answer not found in source`);
  });
  return { ok: issues.length === 0, issues, text: text.join("\n") };
}

export function checkSummary(raw) {
  let s;
  try {
    s = parseJson(raw);
  } catch (e) {
    return { ok: false, issues: [`invalid JSON: ${e.message}`], text: "" };
  }
  if (typeof s?.summary !== "string" || !s.summary.trim() || !Array.isArray(s.key_points) || !s.key_points.every((k) => typeof k === "string")) return { ok: false, issues: ["schema {summary, key_points[]}"], text: "" };
  return { ok: true, issues: [], text: [s.summary, ...s.key_points].join("\n") };
}

/** Splits "[s. N]" paged source into pages. */
export function splitPages(source) {
  const out = [];
  const re = /\[s\.\s*(\d+)\]/g;
  const marks = [...source.matchAll(re)];
  marks.forEach((m, i) => out.push({ page: Number(m[1]), text: source.slice(m.index + m[0].length, marks[i + 1]?.index ?? source.length).trim() }));
  return out;
}

/** Citations are chunk ids like [<uuid>] (the app's rag format). pageById maps id -> page. */
export function checkCitations(answer, pageById, answerPage) {
  const cited = [...String(answer).matchAll(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi)].map((m) => m[1].toLowerCase());
  const issues = [];
  const unknown = cited.filter((c) => !pageById.has(c));
  const pageMarks = [...String(answer).matchAll(/\[s\.\s*(\d+)\]/g)].map((m) => Number(m[1]));
  const badMarks = pageMarks.filter((p) => ![...pageById.values()].includes(p));
  if (!cited.length) issues.push("no citation");
  if (unknown.length) issues.push(`citation to unknown chunk id: ${unknown.join(", ")}`);
  if (badMarks.length) issues.push(`citation to non-existent page: ${badMarks.join(", ")}`);
  const pages = [...new Set(cited.filter((c) => pageById.has(c)).map((c) => pageById.get(c)))];
  if (pages.length && !pages.includes(answerPage)) issues.push(`cited page(s) ${pages.join(",")}, expected ${answerPage}`);
  else if (pages.some((p) => p !== answerPage)) issues.push(`also cites wrong page(s): ${pages.filter((p) => p !== answerPage).join(",")}`);
  return { ok: issues.length === 0, issues, pages };
}

/** Dataset validation (--dry). Returns a list of problems. */
export function validateCase(c) {
  const e = [];
  const id = c?.id ?? "?";
  const add = (m) => e.push(`${id}: ${m}`);
  if (typeof c.id !== "string" || !c.id) add("id");
  if (!["summarize", "quiz", "cite"].includes(c.task)) add("task");
  if (typeof c.source !== "string") return [...e, `${id}: source`];
  const n = c.source.split(/\s+/).filter(Boolean).length;
  const min = c.task === "cite" ? 90 : 150;
  if (n < min || n > 400) add(`source has ${n} words (allowed ${min}-400)`);
  if (!/ə/.test(c.source) || !/[ğıöüçş]/.test(c.source)) add("diacritics (ə + one of ğıöüçş) missing");
  if (/[Ѐ-ӿ]/.test(c.source)) add("Cyrillic in source");
  const ex = c.expected;
  if (!ex || !Array.isArray(ex.must_include) || !ex.must_include.length) return [...e, `${id}: expected.must_include`];
  if (ex.must_not_include !== undefined && !Array.isArray(ex.must_not_include)) add("must_not_include");
  if (typeof c.notes !== "string") add("notes");
  const src = lc(c.source);
  for (const m of ex.must_include) if (!alt(m).some((a) => src.includes(a))) add(`must_include "${m}" not found in source`);
  for (const m of ex.must_not_include ?? []) if (alt(m).some((a) => src.includes(a)) && c.task !== "cite") add(`must_not_include "${m}" is in source`);
  if (c.task === "cite") {
    if (typeof c.question !== "string" || !c.question) add("question");
    const pages = splitPages(c.source);
    if (pages.length < 2 || pages.some((p, i) => p.page !== i + 1)) add("page markers [s. 1], [s. 2]... required (>=2, sequential)");
    if (!pages.some((p) => p.page === ex.answer_page)) add("answer_page does not exist");
    else {
      const pg = pages.find((p) => p.page === ex.answer_page).text;
      for (const m of ex.must_include) if (!alt(m).some((a) => lc(pg).includes(a))) add(`must_include "${m}" not on answer page`);
      for (const m of ex.must_not_include ?? []) if (alt(m).some((a) => lc(pg).includes(a))) add(`must_not_include "${m}" is on the answer page`);
    }
  }
  return e;
}
