import type { StructuredCitation } from "@/lib/edge";
import { pageLabel, type CiteUnit } from "@/features/documents/citations";

type T = (key: `chat.${CiteUnit}Range` | `chat.${CiteUnit}Single`, vars: Record<string, number>) => string;

/** "p. 3, p. 5–7": unique page labels of the citations that carry a page; "" when none do. */
export function pageLabels(cs: readonly Pick<StructuredCitation, "page_start" | "page_end">[], t: T, unit: CiteUnit = "page"): string {
  const out = cs.map((c) => {
    const l = pageLabel(c);
    return l.kind === "single" ? t(`chat.${unit}Single`, { n: l.n }) : l.kind === "range" ? t(`chat.${unit}Range`, { a: l.a, b: l.b }) : "";
  });
  return out.filter((l, i) => l && out.indexOf(l) === i).join(", ");
}
