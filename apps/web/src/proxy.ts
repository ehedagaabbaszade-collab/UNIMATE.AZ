import { buildCsp } from "@/lib/csp";
import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { mfaRoute } from "@unimate/core";
import { MODE_COOKIE, homeFor, parseMode } from "@/lib/mode";
import { isAuthOnlyPath, isProtectedPath } from "@/lib/paths";
import { getSupabaseEnv } from "@/lib/supabase/env";

/**
 * Next 16 "proxy" (formerly middleware): refreshes the Supabase session cookies and redirects
 * unauthenticated visitors away from protected routes. When the backend is not configured it passes
 * requests through so the app can render its "backend not configured" state.
 * Authorization is still enforced by RLS and by the (app) layout's server-side verified-claims check.
 */
async function handle(request: NextRequest) {
  const env = getSupabaseEnv();
  if (!env) return NextResponse.next({ request });

  const { pathname } = request.nextUrl;
  if (!isProtectedPath(pathname) && !isAuthOnlyPath(pathname) && pathname !== "/reset-password") {
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items) {
        for (const { name, value } of items) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of items) response.cookies.set(name, value, options);
      },
    },
  });

  let signedIn: boolean;
  let needsMfa = false;
  try {
    // getClaims verifies the JWT locally with the project's signing keys (no Auth round trip; symmetric keys fall back to one).
    const { data } = await supabase.auth.getClaims();
    signedIn = !!data?.claims.sub;
    // A verified TOTP factor makes nextLevel aal2: the session must be lifted via /mfa before protected pages.
    if (signedIn && data?.claims.aal !== "aal2" && isProtectedPath(pathname)) needsMfa = mfaRoute((await supabase.auth.mfa.getAuthenticatorAssuranceLevel()).data) === "challenge";
  } catch {
    signedIn = false;
  }

  if (!signedIn && isProtectedPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    url.searchParams.set("next", pathname + request.nextUrl.search); // keep deep links like /planner?tab=exams; sign-in passes it through safeNext
    return NextResponse.redirect(url);
  }
  if (needsMfa) {
    const url = request.nextUrl.clone();
    url.pathname = "/mfa";
    url.search = "";
    url.searchParams.set("next", pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }
  if (signedIn && isAuthOnlyPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = homeFor(parseMode(request.cookies.get(MODE_COOKIE)?.value));
    url.search = "";
    return NextResponse.redirect(url);
  }
  if (signedIn && /^\/(teacher|classes|class)(\/|$)/.test(pathname)) {
    // Classes and the teacher portal are hidden (founder decision 2026-12-02): send direct URLs home.
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

/** Adds a per-request nonce CSP: Next reads it from the request header and nonces its own scripts. */
export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({ nonce, dev: process.env.NODE_ENV !== "production", supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, ocr: true });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = await handle(new NextRequest(request, { headers }));
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|ocr/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
