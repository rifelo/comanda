import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createNeonServerClient, sessionUser } from "@/lib/neon/client";

/**
 * Middleware-side Supabase session refresh.
 *
 * Runs on every request (see middleware.ts) so the auth token cookie stays
 * fresh, and so server-rendered pages read a valid session.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  if (process.env.BACKEND === "neon") {
    const user = await sessionUser(request.headers);
    return gate(request, response, user, createNeonServerClient(request.headers) as unknown as SupabaseClient);
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANT: getUser() refreshes the auth token if expired.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return gate(request, response, user, supabase);
}

async function gate(request: NextRequest, response: NextResponse, user: { id: string } | null, supabase: SupabaseClient) {
  // Auth gate: anyone hitting an app route without a session bounces to /login.
  // Public paths: /login, /auth/* (OAuth callback), /api/cron/*, static assets.
  const path = request.nextUrl.pathname;
  // /pos is reachable without a session: a paired POS device authenticates
  // with its device cookie (see lib/pos/devices.ts), and the page itself
  // shows the pairing screen when there's neither a device nor a user.
  const isPublic =
    path === "/pos" ||
    path.startsWith("/pos/") ||
    // The shared shift tablet pairs like the POS (device cookie) — see lib/turno/server.ts.
    path === "/turno" ||
    path.startsWith("/turno/") ||
    // Pairing a tablet / register: the registration code is the credential.
    path === "/emparejar" ||
    // Offline fallback page and the app's service worker (F1).
    path === "/offline" ||
    path === "/sw.js" ||
    // The customers' QR menu: no session, ever.
    path === "/menu" ||
    path.startsWith("/menu/") ||
    // …and the rating page behind the QR on the cup.
    path.startsWith("/c/") ||
    // Privacy policy: Google's sign-in consent screen links to it.
    path === "/privacidad" ||
    path.startsWith("/login") ||
    path.startsWith("/auth/") ||
    // Better Auth's endpoints (sign-in, OAuth callback) when BACKEND=neon.
    path.startsWith("/api/auth/") ||
    path.startsWith("/api/cron") ||
    // Meta's WhatsApp webhook: authenticated by its HMAC signature, not a session.
    path === "/api/whatsapp" ||
    // «Ayuda» (the team app's chat): staff and the paired shift tablet call it;
    // the handler gates itself with requireTurnoContext, like /turno/*.
    path === "/api/asistente" ||
    // Payo (payo.co-manda.com, the shift agent): page and API gate themselves the same way.
    path === "/payo" ||
    path.startsWith("/payo/") ||
    path === "/api/payo" ||
    path.startsWith("/_next") ||
    path.startsWith("/icons") ||
    path === "/manifest.json" ||
    path === "/favicon.ico";

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }

  // Role gate: staff may only reach the staff routes (see isStaffPath) — the
  // register and the shift app are public here and resolve their own
  // context. Every other authenticated app route is admin-only, so a staff
  // user who lands on one is bounced to the shift app. The role-aware `/`
  // landing page and the `requireAdmin` layout guard still apply — this just
  // makes the boundary explicit and central.
  if (user && !isPublic && !isStaffPath(path)) {
    // Skip the lookup on prefetch requests — they never render, and the real
    // navigation (plus the layout guard) still enforces the boundary.
    const isPrefetch =
      request.headers.get("next-router-prefetch") === "1" ||
      (request.headers.get("sec-purpose") ?? "").includes("prefetch");
    if (!isPrefetch) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .single<{ role: string }>();
      if (profile?.role === "staff") {
        const url = request.nextUrl.clone();
        url.pathname = "/turno";
        url.search = "";
        return NextResponse.redirect(url);
      }
    }
  }

  return response;
}

/**
 * The routes a staff member is allowed to reach. `/` is included because it's
 * the role-aware landing page that immediately bounces them to `/turno`.
 * `/turno/*`, `/pos`, `/emparejar` and `/offline` are also public above (the
 * pages gate themselves); they're listed so the boundary reads in one place.
 * `/home`, `/today`, `/shift/*` stay until P1 turns them into redirects.
 */
function isStaffPath(path: string): boolean {
  return (
    path === "/" ||
    path === "/turno" ||
    path.startsWith("/turno/") ||
    path === "/pos" ||
    path.startsWith("/pos/") ||
    path === "/emparejar" ||
    path === "/offline" ||
    // The org selector must be reachable by any authenticated user. A no-org
    // user defaults to role 'staff', which would otherwise bounce them off the
    // selector and loop /organizaciones → /turno → …
    path === "/organizaciones" ||
    path === "/home" ||
    path === "/today" ||
    path.startsWith("/today/") ||
    path === "/shift" ||
    path.startsWith("/shift/") ||
    // Weekly pay receipts: a barista opens their own (the handler checks whose it is).
    path.startsWith("/api/pagos/comprobante/")
  );
}
