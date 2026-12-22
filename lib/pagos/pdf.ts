import "server-only";
import { readFile } from "fs/promises";
import path from "path";
import type { RecursosComprobante } from "./comprobante";
import { PAGINAR } from "@/lib/reportes/semanal-html";

/**
 * HTML → Letter PDF with headless Chromium (the receipt's design is HTML/CSS,
 * so Chromium keeps it exact). On Vercel: @sparticuz/chromium; locally: the
 * Playwright browser already used by the e2e scripts.
 */

let recursos: Promise<RecursosComprobante> | null = null;

/** Fonts + brand icon, read once per instance (traced into the function via next.config). */
export function recursosComprobante(): Promise<RecursosComprobante> {
  recursos ??= (async () => {
    // Files come in through outputFileTracingIncludes (next.config); keep the tracer from following cwd.
    const raiz = /*turbopackIgnore: true*/ process.cwd();
    const b64 = async (p: string) => (await readFile(path.join(/*turbopackIgnore: true*/ raiz, p))).toString("base64");
    const [nority, dela, delightLight, delightBold, icono] = await Promise.all([
      b64("app/menu/fonts/nority-display.woff2"),
      b64("app/fonts/dela-gothic-one-normal.woff2"),
      b64("app/menu/fonts/delight-light.woff2"),
      b64("app/menu/fonts/delight-bold.woff2"),
      readFile(path.join(/*turbopackIgnore: true*/ raiz, "lib/pagos/icono-payo.svg"), "utf8"),
    ]);
    return { nority, dela, delightLight, delightBold, icono };
  })();
  recursos.catch(() => (recursos = null));
  return recursos;
}

async function navegador() {
  const { chromium } = await import("playwright-core");
  if (process.env.VERCEL) {
    const sparticuz = (await import("@sparticuz/chromium")).default;
    return chromium.launch({ executablePath: await sparticuz.executablePath(), args: sparticuz.args, headless: true });
  }
  // Local: the full playwright package knows where its browser lives.
  const pw = await import("playwright");
  return pw.chromium.launch();
}

/** Renders each HTML to a one-page Letter PDF, sharing one browser. */
export async function pdfsDeHtml(htmls: string[]): Promise<Buffer[]> {
  if (!htmls.length) return [];
  const browser = await navegador();
  try {
    const out: Buffer[] = [];
    for (const html of htmls) {
      const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      // The brand icon's 1080×1080 artboard has wide margins: crop the viewBox to the drawing.
      await page.evaluate(() => {
        const el = document.querySelector("svg.icono") as SVGSVGElement | null;
        if (!el) return;
        const b = el.getBBox();
        el.setAttribute("viewBox", `${b.x - 2} ${b.y - 2} ${b.width + 4} ${b.height + 4}`);
      });
      out.push(Buffer.from(await page.pdf({ format: "Letter", printBackground: true, pageRanges: "1" })));
      await page.close();
    }
    return out;
  } finally {
    await browser.close();
  }
}

/** The weekly team report (lib/reportes/semanal-html.ts): many A4-shaped pages. Fails rather than drop a review. */
export async function pdfReporte(html: string, resenas: number): Promise<Buffer> {
  const browser = await navegador();
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1528 } });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const r = (await page.evaluate(PAGINAR)) as { paginas: number; filas: number; sePasan: number[] };
    if (r.filas !== resenas) throw new Error(`El reporte tiene ${r.filas} de ${resenas} reseñas.`);
    if (r.sePasan.length) console.warn("[reporte-semanal] páginas que no caben:", r.sePasan.join(", "));
    return Buffer.from(await page.pdf({ width: "1080px", height: "1528px", printBackground: true }));
  } finally {
    await browser.close();
  }
}
