import { buildCsp } from "./lib/csp";
import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { decide, isPublicPath, isStaff, toRole } from "./lib/guard";
import { isMfaPath, mfaAfterRole, mfaBeforeRole, staffMfaRoute } from "./lib/mfa";
import { getSupabaseEnv } from "./lib/supabase/env";

/**
 * Next 16 "proxy" (formerly middleware). Refreshes the Supabase session cookies, sends visitors without a session to
 * /sign-in and signed-in users whose profiles.role does not allow the path to /access-denied. The role is read with the
 * user's own JWT (server-side query). Pages and the layout repeat the check (src/lib/session.ts) and the database
 * re-checks inside every RPC. When the backend is not configured it passes through so the not-configured state renders.
 */
async function handle(request: NextRequest) {
  const env = getSupabaseEnv();
  if (!env) return NextResponse.next({ request });

  const { pathname } = request.nextUrl;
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

  let userId: string | null;
  try {
    userId = (await supabase.auth.getUser()).data.user?.id ?? null;
  } catch {
    userId = null;
  }
  const redirectTo = (to: string, withNext: boolean) => {
    const url = request.nextUrl.clone();
    url.pathname = to;
    url.search = "";
    if (withNext && pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  };
  // MFA state first: at aal1 with a verified factor the restrictive RLS hides profiles, so the role read below would fail.
  let route: ReturnType<typeof staffMfaRoute> = "app";
  if (userId && !isPublicPath(pathname)) {
    try {
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      route = staffMfaRoute(error ? null : data);
    } catch {
      route = "challenge";
    }
    const to = mfaBeforeRole(route);
    if (to) return redirectTo(to, true);
  }
  let role = null;
  if (userId && (!isPublicPath(pathname) || pathname === "/mfa/enroll")) {
    try {
      const { data } = await supabase.from("profiles").select("role").eq("id", userId).maybeSingle<{ role: string }>();
      role = toRole(data?.role);
    } catch {
      role = null;
    }
  }

  if (pathname === "/sign-in" && userId) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  const decision = isMfaPath(pathname) && !userId ? { kind: "sign-in" as const } : decide(!!userId, role, pathname);
  if (decision.kind === "sign-in") {
    const url = request.nextUrl.clone();
    url.pathname = "/sign-in";
    url.search = "";
    if (pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  if (decision.kind === "denied") {
    const url = request.nextUrl.clone();
    url.pathname = "/access-denied";
    url.search = "";
    return NextResponse.redirect(url);
  }
  const to = mfaAfterRole(route, isStaff(role), pathname);
  if (to) return redirectTo(to, to === "/mfa/enroll");
  return response;
}

/** Adds a per-request nonce CSP: Next reads it from the request header and nonces its own scripts. */
export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({ nonce, dev: process.env.NODE_ENV !== "production", supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, ocrCdn: false });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = await handle(new NextRequest(request, { headers }));
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|brand/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
