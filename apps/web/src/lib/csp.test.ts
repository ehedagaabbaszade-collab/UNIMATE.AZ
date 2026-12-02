import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp";

describe("buildCsp", () => {
  const prod = buildCsp({ nonce: "abc", dev: false, supabaseUrl: "https://x.supabase.co", ocr: true });
  it("production: nonce, strict-dynamic, no unsafe-eval/inline scripts", () => {
    const script = prod.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toContain("'nonce-abc'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(prod).toContain("upgrade-insecure-requests");
    expect(prod).toContain("connect-src 'self' https://x.supabase.co wss://x.supabase.co");
  });
  it("ocr: same-origin only, wasm allowed, no CDN, no blob workers", () => {
    expect(prod).not.toContain("jsdelivr");
    expect(prod).toContain("worker-src 'self';");
    expect(prod).toContain("'wasm-unsafe-eval'");
  });
  it("dev allows unsafe-eval", () => {
    expect(buildCsp({ nonce: "n", dev: true })).toContain("'unsafe-eval'");
  });
});
