import type { NextConfig } from "next";

/**
 * Comanda is "installable" via the web manifest + meta tags only.
 * We deliberately don't ship a service worker because the user confirmed
 * offline support isn't needed. If/when offline becomes a requirement,
 * add @serwist/next or a Workbox-based SW here.
 */
const PDF_FILES = [
  "app/menu/fonts/*.woff2",
  "app/fonts/dela-gothic-one-normal.woff2",
  "lib/pagos/icono-payo.svg",
  "node_modules/@sparticuz/chromium/**",
  "node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/**",
  "node_modules/playwright-core/**",
  "node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/**",
];

const nextConfig: NextConfig = {
  experimental: {
    // Server actions handle the entire staff flow; bumping the body limit
    // so photos can ride along.
    serverActions: {
      bodySizeLimit: "8mb",
    },
  },
  // The weekly pay receipt (lib/pagos/pdf.ts) reads its fonts and icon from
  // disk and launches Chromium: trace those files into the functions that render it.
  outputFileTracingIncludes: Object.fromEntries(["/api/cron/pagos-semana", "/api/payo", "/equipo/pagos"].map((r) => [r, PDF_FILES])),
  serverExternalPackages: ["@sparticuz/chromium", "playwright-core"],
  images: {
    remotePatterns: [
      // Supabase Storage signed URLs
      { protocol: "https", hostname: "*.supabase.co" },
    ],
  },
};

export default nextConfig;
