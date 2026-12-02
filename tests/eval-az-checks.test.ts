import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs checkers (no types)
import * as k from "../evals/az/checks.mjs";
import fs from "node:fs";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SRC = "Fotosintez xloroplastlarda gedir və xlorofil işığı udur. Qaranlıq fazada qlükoza sintez edilir.";

describe("eval-az checkers", () => {
  it("language", () => {
    expect(k.checkAzerbaijani("Bu proses hüceyrənin nüvəsində gedir və o, irsi məlumatı saxlayır, çünki bir çox ən vacib genlər orada yerləşir.").ok).toBe(true);
    expect(k.checkAzerbaijani("Bu süreç hücrenin çekirdeğinde gerçekleşir ve kalıtsal bilgiyi korur, çünkü çok önemli genler orada bulunur.").ok).toBe(false);
    expect(k.checkAzerbaijani("Этот процесс происходит в ядре клетки и хранит наследственную информацию организма.").ok).toBe(false);
  });
  it("coverage and forbidden", () => {
    expect(k.coverage("İsmayıl Xətai 1501-ci ildə", ["1501", "xətai", "Təbriz|Qəzvin"]).missing).toEqual(["Təbriz|Qəzvin"]);
    expect(k.forbidden("altı ölkə", ["altı"])).toEqual(["altı"]);
  });
  const q = (o: object) => JSON.stringify({ questions: [{ prompt: "Fotosintez harada gedir?", options: ["xloroplastlarda", "nüvədə", "ribosomda", "vakuolda"], answer_index: 0, explanation: "x", ...o }] });
  it("quiz validity", () => {
    expect(k.checkQuiz("```json\n" + q({}) + "\n```", { source: SRC, count: 1 }).ok).toBe(true);
    expect(k.checkQuiz(q({}), { source: SRC, count: 2 }).issues[0]).toMatch(/expected 2/);
    expect(k.checkQuiz("not json", { source: SRC, count: 1 }).ok).toBe(false);
    expect(k.checkQuiz(q({ answer_index: 7 }), { source: SRC, count: 1 }).ok).toBe(false);
    expect(k.checkQuiz(q({ answer_index: 1, explanation: "Bakteriyalarda belədir" }), { source: SRC, count: 1 }).issues.join()).toMatch(/not found in source/);
  });
  it("citations", () => {
    const m = new Map([[U(1), 1], [U(2), 2]]);
    expect(k.checkCitations(`Cavab [${U(2)}].`, m, 2).ok).toBe(true);
    expect(k.checkCitations(`Cavab [${U(1)}].`, m, 2).issues[0]).toMatch(/expected 2/);
    expect(k.checkCitations(`Cavab [${U(9)}]`, m, 2).issues.join()).toMatch(/unknown chunk/);
    expect(k.checkCitations("Cavab [s. 7]", m, 2).issues.join()).toMatch(/non-existent page/);
    expect(k.checkCitations("Cavab", m, 2).issues[0]).toBe("no citation");
  });
  it("dataset passes validation", () => {
    const cases = fs.readFileSync("evals/az/cases.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(cases.flatMap(k.validateCase)).toEqual([]);
    expect(k.validateCase({ ...cases.find((c: any) => c.task === "cite"), source: "Salam dünya" })).not.toEqual([]);
  });
});
