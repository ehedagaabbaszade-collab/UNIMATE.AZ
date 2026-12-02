/** Per-request Content-Security-Policy (nonce + strict-dynamic). Built in src/proxy.ts; Next adds the nonce to its own scripts. */
export function buildCsp({ nonce, dev, supabaseUrl, ocr }: { nonce: string; dev: boolean; supabaseUrl?: string; ocr?: boolean }): string {
  let sb = "https://*.supabase.co";
  let sbWs = "wss://*.supabase.co";
  try {
    const u = new URL(supabaseUrl ?? "");
    sb = u.origin;
    sbWs = `wss://${u.host}`;
  } catch {
    // unset/invalid URL: keep the wildcard fallback
  }
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${ocr ? " 'wasm-unsafe-eval'" : ""}${dev ? " 'unsafe-eval'" : ""}`,
    `worker-src 'self'`,
    "style-src 'self' 'unsafe-inline'", // shortcut: Next/React inline style attributes; tighten with style nonces later
    "font-src 'self' data:",
    `img-src 'self' data: blob: ${sb}`,
    "media-src 'self' blob:",
    `connect-src 'self' ${sb} ${sbWs}${dev ? " ws://localhost:* http://localhost:*" : ""}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}
