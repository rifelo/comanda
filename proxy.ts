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
  if (MENU_HOSTS.has(host)) {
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
  // Payo: "/" is the app; everything else (login, /api, /_next…) is the same app as co-manda.com.
  if (PAYO_HOSTS.has(host) && request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/payo";
    return NextResponse.rewrite(url);
  }
  return await updateSession(request);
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
