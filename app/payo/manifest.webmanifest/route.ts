import { NextResponse } from "next/server";

/**
 * Manifest for Payo (payo.co-manda.com), linked only from /payo. Its own
 * `id` keeps it a separate install from the staff app; on the payo host "/"
 * rewrites to /payo (proxy.ts), and start_url /payo works on both hosts.
 */
const manifest = {
  id: "/payo",
  name: "Payo · turnos PA'YO",
  short_name: "Payo",
  description: "Quién trabaja cuándo y reemplazos de turno del equipo.",
  start_url: "/payo",
  scope: "/",
  display: "standalone",
  orientation: "portrait",
  background_color: "#502b1c",
  theme_color: "#f9f7e8",
  lang: "es",
  categories: ["business", "productivity"],
  launch_handler: { client_mode: "focus-existing" },
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icons/icon-256.png", sizes: "256x256", type: "image/png" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

export const dynamic = "force-static";

export function GET() {
  return NextResponse.json(manifest, {
    headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=3600" },
  });
}
