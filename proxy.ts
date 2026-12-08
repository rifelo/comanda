import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

/** The café's own domain serves only the customers' menu (app/menu). */
const MENU_HOSTS = new Set(["cafepayo.com", "www.cafepayo.com"]);
/** Payo, the team's shift agent (app/payo): its home is "/" on its own subdomain. */
const PAYO_HOSTS = new Set(["payo.co-manda.com", "payo.localhost"]);

// Next 16 renamed `middleware` -> `proxy`. The hook function name must be `proxy`
// for the framework to pick it up.
export async function proxy(request: NextRequest) {
  const host = (request.headers.get("host") ?? "").split(":")[0].toLowerCase();
  if (MENU_HOSTS.has(host)) return menuHost(request);
  const viejas = authDuplicadas(request);
  const response = await appHost(request, host);
  // Drop the host-only copies (no Domain attribute) so only the shared one stays.
  for (const name of viejas) {
    response.headers.append("set-cookie", `${name}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`);
  }
  return response;
}

/**
 * Since AUTH_COOKIE_DOMAIN (8-dic) the session cookie is set for co-manda.com
 * and its subdomains. Browsers that still hold the old www-only cookie send
 * both copies, the old one first — and Better Auth reads the FIRST copy, so a
 * fresh sign-in was ignored and the register looped back to /login. Keep the
 * last copy (the newest, shared one) for this request and return the names so
 * the response deletes the host-only copy.
 */
function authDuplicadas(request: NextRequest): string[] {
  const raw = request.headers.get("cookie");
  if (!raw || !raw.includes("better-auth.")) return [];
  const ultimo = new Map<string, string>();
  const veces = new Map<string, number>();
  for (const par of raw.split(/;\s*/)) {
    const i = par.indexOf("=");
    if (i < 1) continue;
    const name = par.slice(0, i).trim();
    if (!name.includes("better-auth.")) continue;
    ultimo.set(name, par.slice(i + 1));
    veces.set(name, (veces.get(name) ?? 0) + 1);
  }
  const dup = [...veces].filter(([, n]) => n > 1).map(([name]) => name);
  if (!dup.length) return [];
  const limpio = raw
    .split(/;\s*/)
    .filter((par) => !dup.includes(par.slice(0, par.indexOf("=")).trim()))
    .concat(dup.map((name) => `${name}=${ultimo.get(name)}`))
    .join("; ");
  request.headers.set("cookie", limpio);
  return dup;
}

async function appHost(request: NextRequest, host: string) {
  // Payo: "/" is the app; everything else (login, /api, /_next…) is the same app as co-manda.com.
  if (PAYO_HOSTS.has(host) && request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/payo";
    return NextResponse.rewrite(url, { request: { headers: request.headers } });
  }
  return await updateSession(request);
}

function menuHost(request: NextRequest) {
  // No session on this domain: "/" is the landing, "/menu" the menu, "/c/…" a rating, and nothing
  // else of the app (panel, POS, login) answers here — any other page goes
  // back to the menu.
  const path = request.nextUrl.pathname;
  // "/puntos" is where customers check their points (app/menu/puntos).
  if (path === "/puntos") {
    const url = request.nextUrl.clone();
    url.pathname = "/menu/puntos";
    return NextResponse.rewrite(url);
  }
  // "/" is the landing (app/menu/inicio): menu, points, ranking, insights.
  if (path === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/menu/inicio";
    return NextResponse.rewrite(url);
  }
  if (path === "/menu") return NextResponse.next();
  // "/desde/<origen>" is the QR of a printed piece (app/menu/desde): counts the scan, then the menu.
  if (path.startsWith("/desde/")) {
    const url = request.nextUrl.clone();
    url.pathname = `/menu${path}`;
    return NextResponse.rewrite(url);
  }
  // "/c/<code>" is the rating page behind the QR on the cup (app/c).
  if (path.startsWith("/menu/") || path.startsWith("/c/") || path.startsWith("/_next")) return NextResponse.next();
  const home = request.nextUrl.clone();
  home.pathname = "/";
  home.search = "";
  return NextResponse.redirect(home);
}

export const config = {
  // Skip proxy for static files and Next internals. `.webmanifest` covers the
  // POS app manifest (app/pos/manifest.ts) — a manifest fetch must never hit
  // the auth round-trip or a login redirect. Same for both service workers
  // (pos-sw.js, sw.js) and the static offline page the app SW precaches.
  // Fonts (.woff2) too: the printed tickets and labels load them from
  // /labels/fonts and must not depend on a session cookie.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icons|manifest.json|pos-sw\\.js|sw\\.js|offline$|.*\\.svg$|.*\\.woff2$|.*\\.png$|.*\\.jpg$|.*\\.webmanifest$).*)",
  ],
};
