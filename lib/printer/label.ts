/**
 * Order label layout → 1-bit raster for the Niimbot head.
 *
 * Draws on an offscreen <canvas> (browser only), then thresholds to 1 bit and
 * packs MSB-first rows of exactly HEAD_WIDTH_BYTES, which is what
 * lib/printer/niimbot.ts#rowPacket expects.
 *
 * Geometry, bench-calibrated on 50×30 mm gap labels:
 *  · The head is 48 mm (384 dots) but the last ~2 mm fall off the label, so ink
 *    stays inside INK_RIGHT (46 mm). Rows are still 384 dots wide — narrower
 *    rows are unparseable by the printer.
 *  · The design is 28 mm tall, shifted TOP_OFFSET_MM down so it sits centred on
 *    the 30 mm label instead of hugging the leading edge.
 */

import { create as createQr } from "qrcode";
import { HEAD_WIDTH_BYTES, HEAD_WIDTH_PX, PX_PER_MM } from "./niimbot";

export interface LabelRaster {
  width: number;
  height: number;
  /** One entry per row along the feed; each HEAD_WIDTH_BYTES, bit set = black. */
  rows: Uint8Array[];
}

export interface OrderLabelInput {
  /** The table's roster. When present the label names the table, not one person. */
  people?: string[];
  /** Customer name typed on the ticket; may be empty. */
  name: string;
  /** Human folio, "A-247". */
  folio: string;
  /** Station label shown small on top ("Caja 01"). */
  station?: string;
  /** Business name for the kicker line. */
  orgName?: string;
  /** Brand line art (the hand that hands the cup over), drawn at the foot of a named label. */
  art?: (CanvasImageSource & { width: number; height: number }) | null;
}

const LABEL_H_MM = 28;
const TOP_OFFSET_MM = 2;
const INK_LEFT = 1 * PX_PER_MM;
const INK_RIGHT = 46 * PX_PER_MM;
/** Luminance below this burns. Text is antialiased; 160 keeps strokes solid. */
const THRESHOLD = 160;

/** The hand on the name label: drawn this wide, this far from the ink edge, with this much showing above the bottom edge. */
const HAND_W = 188;
const HAND_LEFT = 18;
const HAND_SHOW = 72;
/** The hand is one even line: every pixel it touches burns, so it prints as heavy as on the sheet (~0.4 mm). */
const HAND_THRESHOLD = 215;

const FALLBACK_SANS = '"Arial", "Helvetica", "Segoe UI", sans-serif';
const FALLBACK_MONO = '"Consolas", "Courier New", monospace';

/**
 * Labels use the app's own typography: the brand display face for the hero
 * lines (the same `--font-slab` every heading uses — Dela Gothic One, chosen
 * to match PA'YO's Nority wordmark) and the mono face for the small
 * technical lines, exactly as the screens do. next/font mangles the family
 * name at build time, so it's read off the CSS variable at draw time; the
 * hard-coded stacks stay as the fallback (and for the unit tests, which run
 * without a document).
 */
function cssFamily(varName: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return v ? `${v}, ${fallback}` : fallback;
}
/** Brand display face. Single weight — never ask for bold (faux bold smears at 1 bit). */
const displayFont = () => cssFamily("--font-slab", FALLBACK_SANS);
const monoFont = () => cssFamily("--font-mono", FALLBACK_MONO);
/** Phrase face (Delight Bold). Loaded as weight 700 — always ask for bold. */
const fraseFont = () => cssFamily("--font-frase", FALLBACK_SANS);

/**
 * The cup labels (2026-11, «Etiquetas Café Pa' Yo · 50 × 30 mm» canvas) also
 * use the menu's Delight Light for the phrase and the call to scan. It is not
 * loaded on /pos, so it is registered here from /labels/fonts and cached by
 * the POS worker.
 */
const DELIGHT_LIGHT_FAMILY = "PayoLabelDelightLight";
const delightLight = () => `"${DELIGHT_LIGHT_FAMILY}", ${FALLBACK_SANS}`;
/**
 * The handwritten lines of the cup labels (phrase, options, «Escanéame») are
 * set in Ink Free since 2026-12-13 (owner). It is a Windows system face — the
 * register that prints has it — so it is asked for by name, not shipped:
 * anywhere it is missing the stack falls back to Delight Light.
 */
const manuscrita = () => `"Ink Free", ${delightLight()}`;
/**
 * The name on the cup and the «PA'» pill are set in Nority Display, the face of
 * the wordmark, since 2026-12-13 (owner, «Letrero» design). Registered here
 * like Delight Light; anywhere it fails to load the display face prints.
 */
const NORITY_FAMILY = "PayoLabelNority";
const nority = () => `"${NORITY_FAMILY}", ${displayFont()}`;
export const CUP_LABEL_FONTS = ["/labels/fonts/delight-light.woff2", "/labels/fonts/nority-display.woff2"] as const;
/** The three hands of the brand drawn on the name label, one per cup at random. */
export const CUP_HANDS = ["/labels/mano-taza-asa.svg", "/labels/mano-taza.svg", "/labels/mano-platillo.svg"] as const;
/** The PA'YO mark on the drink label. */
export const CUP_ICON = "/labels/payo-icono.svg";
/** Christmas line art (ElevenLabs, 2026-11) for `arte`. Not printed since the owner kept the phrase (2026-11-14). */
export const CUP_XMAS_ART = "/labels/navidad-reno.png";
export const CUP_LABEL_ASSETS: readonly string[] = [...CUP_LABEL_FONTS, ...CUP_HANDS, CUP_ICON];

let cupFacesLoading: Promise<void> | null = null;
function loadCupFaces(): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") return Promise.resolve();
  if (!cupFacesLoading) {
    const face = async (family: string, url: string, weight: string) => {
      const f = new FontFace(family, `url(${url})`, { weight, style: "normal" });
      await f.load();
      document.fonts.add(f);
    };
    cupFacesLoading = Promise.all([
      face(DELIGHT_LIGHT_FAMILY, CUP_LABEL_FONTS[0], "300"),
      face(NORITY_FAMILY, CUP_LABEL_FONTS[1], "400"),
    ]).then(
      () => undefined,
      (err) => {
        cupFacesLoading = null; // try again on the next label
        console.warn("[label] cup label fonts:", err);
      },
    );
  }
  return cupFacesLoading;
}

/**
 * Canvas draws with whatever is loaded at that instant, so a cold label
 * would silently fall back to Arial. Awaited by the print queue before it
 * rasterizes a job.
 */
export async function ensureLabelFonts(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load(`96px ${displayFont()}`),
      document.fonts.load(`bold 30px ${monoFont()}`),
      document.fonts.load(`bold 30px ${fraseFont()}`),
      loadCupFaces(),
    ]);
    await document.fonts.ready;
  } catch {
    // Not fatal: the fallback stack still prints.
  }
}

/**
 * Bare order number from a folio: "A-247" → "247". Folios without a series
 * prefix ("PRUEBA") come back unchanged.
 */
/**
 * Kicker of the cup label: the person's name when the line has one
 * ("PA' JUAN"), otherwise the brand. Pure — unit-tested.
 */
export function drinkKicker(customer: string | undefined | null, brand: string | undefined | null): string {
  const who = (customer ?? "").replace(/\s+/g, " ").trim();
  if (who) return `PA' ${who}`.toUpperCase();
  return (brand ?? "").trim().toUpperCase();
}

/**
 * The table's names for the order label, joined with " · ". When the full
 * list doesn't fit (per the injected predicate), names are dropped from the
 * end and " +N" is appended, so the label always names as many as fit.
 */
export function rosterLine(people: ReadonlyArray<string>, fits: (s: string) => boolean): string {
  const names = people.map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!names.length) return "";
  for (let keep = names.length; keep >= 1; keep--) {
    const rest = names.length - keep;
    const s = names.slice(0, keep).join(" · ") + (rest ? ` +${rest}` : "");
    if (fits(s)) return s;
  }
  return `${names.length} personas`;
}

export function orderNumber(folio: string): string {
  const m = /^[A-Za-z]+-(\d+)$/.exec(folio.trim());
  return m ? m[1] : folio.trim();
}

/**
 * Render the label the cashier expects after "Cobrar": "Pa'" and then the
 * customer's name as the hero, with the folio underneath so the kitchen can
 * match it to the ticket. When no name was captured the bare order number
 * ("247", not "A-247") is the hero instead — that's what the barista calls
 * out — and the "Pa'" line is dropped.
 */
export function renderOrderLabel(input: OrderLabelInput): LabelRaster {
  const W = HEAD_WIDTH_PX;
  const H = LABEL_H_MM * PX_PER_MM;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");

  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";

  const inkW = INK_RIGHT - INK_LEFT;
  const cx = INK_LEFT + inkW / 2;
  const name = input.name.trim();
  const people = (input.people ?? []).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  const roster = people.length > 0;
  const hero = name || orderNumber(input.folio);

  // "Pa'" over the name, the way the barista hands it over. Without a name
  // the hero is the order number and the line is dropped. With a roster the
  // "Pa'" belongs on each cup, so the label names the table instead.
  let y = 6;
  if (name && !roster) {
    ctx.font = `24px ${displayFont()}`;
    ctx.textAlign = "left";
    ctx.fillText("Pa'", INK_LEFT, y);
    y += 26;
  }

  // Footer: folio (+ the roster), or nothing if the folio is already the hero.
  const ROSTER_LH = 18;
  // A reprinted name (Etiquetas screen) may have no order behind it.
  const hasFolio = input.folio.trim().length > 0;
  // One person's label with the brand art: the hand reaches up from the
  // bottom edge on the left, cut by the label as on the designer's sheet,
  // and the folio moves to its right. The name keeps the space above.
  const art = name && !roster && input.art && input.art.width > 0 && input.art.height > 0 ? input.art : null;
  const footerH = art ? HAND_SHOW : roster ? 44 + 4 + ROSTER_LH * 2 : name && hasFolio ? 44 : 0;
  const heroTop = y;
  const heroBottom = H - footerH - 6;

  // Hero: name autofit to ≤ 2 lines, centred.
  ctx.textAlign = "center";
  const { size, lines } = fitLines(ctx, hero, inkW, heroBottom - heroTop, 150, 22, 2, `{px}px ${displayFont()}`);
  ctx.font = `${size}px ${displayFont()}`;
  const lineH = Math.round(size * 1.12);
  let ty = heroTop + Math.max(0, (heroBottom - heroTop - lineH * lines.length) / 2);
  for (const line of lines) {
    ctx.fillText(line, cx, ty);
    ty += lineH;
  }

  if (art) {
    const h = Math.round((HAND_W * art.height) / art.width);
    stampMark(ctx, art, INK_LEFT + HAND_LEFT, H - HAND_SHOW, HAND_W, h, HAND_THRESHOLD);
    if (hasFolio) {
      ctx.font = `bold 26px ${monoFont()}`;
      ctx.textAlign = "right";
      ctx.fillText(input.folio, INK_RIGHT, H - 38);
    }
  } else if ((name && hasFolio) || roster) {
    const ry = H - footerH;
    ctx.fillRect(INK_LEFT, ry, inkW, 2);
    ctx.font = `bold 30px ${monoFont()}`;
    ctx.textAlign = "center";
    ctx.fillText(input.folio, cx, ry + 8);
    if (roster) {
      ctx.font = `15px ${monoFont()}`;
      const text = rosterLine(people, (s) => wrap(ctx, s, inkW).length <= 2);
      const lines = wrap(ctx, text, inkW).slice(0, 2);
      lines.forEach((l, i) => ctx.fillText(l, cx, ry + 8 + 36 + i * ROSTER_LH));
    }
  }

  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM);
}

// The portrait labels (menu + "síguenos") are 30 × 50 mm and print turned
// 90° on the 50 × 30 stock: the design's height runs across the head and its
// width along the feed. Ink area: 45 × 28 mm.
const DRINK_W = 28 * PX_PER_MM; // design width  → along the feed
const DRINK_H = 45 * PX_PER_MM; // design height → across the head
/** Default threshold for stamped line art: only clearly dark pixels burn, so the lines inside a drawing survive the scale-down. */
const ICON_THRESHOLD = 96;

export interface InstagramLabelInput {
  /** Handle with or without "@" ("cafepayo"). */
  handle: string;
  orgName?: string;
  /** Brand line art drawn above the QR (optional). */
  cup?: (CanvasImageSource & { width: number; height: number }) | null;
}

/** Normalised handle + profile URL: "@CafePayo " → { handle: "cafepayo", url: "https://www.instagram.com/cafepayo" }. */
export function instagramLink(handle: string): { handle: string; url: string } {
  const h = handle.trim().replace(/^@/, "").replace(/\/+$/, "").toLowerCase();
  return { handle: h, url: `https://www.instagram.com/${h}` };
}

/**
 * "Síguenos" label: the QR to the Instagram profile, the handle underneath.
 */
export function renderInstagramLabel(input: InstagramLabelInput): LabelRaster {
  const { handle, url } = instagramLink(input.handle);
  return renderQrLabel({ url, kicker: "SÍGUENOS", title: `@${handle}`, cup: input.cup });
}

export interface CalificaLabelInput {
  /** The one-use rating link of this cup (lib/calificaciones `urlCalificacion`). */
  url: string;
  cup?: (CanvasImageSource & { width: number; height: number }) | null;
}

/**
 * The label that asks for a rating: a QR that is this sale's own, good for
 * one answer, with the reason to scan it under it.
 */
export function renderCalificaLabel(input: CalificaLabelInput): LabelRaster {
  return renderQrLabel({ url: input.url, kicker: "CALIFÍCANOS", title: "y gana puntos", cup: input.cup });
}

/**
 * A QR label, portrait like the menu ones: the brand cup on top, the rule, a
 * big QR and two lines underneath (a small kicker and a title). Printed
 * turned 90° on the 50 × 30 mm stock.
 */
function renderQrLabel(input: { url: string; kicker: string; title: string; cup?: (CanvasImageSource & { width: number; height: number }) | null }): LabelRaster {
  const W = HEAD_WIDTH_PX;
  const H = DRINK_W;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";

  ctx.save();
  ctx.translate(INK_RIGHT, 0);
  ctx.rotate(Math.PI / 2);

  const M = 14;
  const innerW = DRINK_W - M * 2;
  const cx = DRINK_W / 2;
  const url = input.url;

  // brand illustration
  let y = 6;
  if (input.cup && input.cup.width > 0) {
    const maxH = 86;
    const scale = Math.min(innerW / input.cup.width, maxH / input.cup.height);
    const w = Math.round(input.cup.width * scale);
    const h = Math.round(input.cup.height * scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(input.cup, Math.round(cx - w / 2), y, w, h);
    y += h + 12;
  } else {
    y = 22;
  }

  ctx.fillRect(M, y, innerW, 3);
  const qrTop = y + 14;

  // title and its kicker, bottom-anchored
  const at = input.title;
  let size = 26;
  for (; size >= 14; size -= 2) {
    ctx.font = `${size}px ${displayFont()}`;
    if (ctx.measureText(at).width <= innerW) break;
  }
  ctx.textAlign = "center";
  const atTop = DRINK_H - 8 - Math.round(size * 1.15);
  ctx.font = `${size}px ${displayFont()}`;
  ctx.fillText(at, cx, atTop);
  ctx.font = `bold 11px ${monoFont()}`;
  setTracking(ctx, "2px");
  ctx.fillText(input.kicker, cx, atTop - 17);
  setTracking(ctx, "0px");

  // QR: as big as the gap between the rule and the kicker allows
  const qrBox = Math.max(60, Math.min(innerW, atTop - 24 - qrTop));
  const qr = createQr(url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const mod = Math.max(2, Math.floor(qrBox / (n + 4)));
  const qrPx = n * mod;
  const qx = Math.round(cx - qrPx / 2);
  const qy = qrTop + Math.round((qrBox - qrPx) / 2);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) ctx.fillRect(qx + c * mod, qy + r * mod, mod, mod);
    }
  }

  ctx.restore();
  // Like the sticker: only clearly dark pixels burn, so the thin white lines
  // inside the cup drawing survive the scale-down.
  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM, 96);
}

export interface MessageLabelInput {
  /** The phrase (≤ 140 chars, plain text). */
  text: string;
  /** Instagram handle printed under the phrase, without "@". */
  handle?: string | null;
}

// The phrase label is landscape 50 × 30 mm: just the phrase, centred, in
// Delight Bold (shrinking as it gets longer) and the @handle underneath.
// Laid out in the sheet's own points and scaled into the 45 × 28 mm ink area.
const SHEET_PT = 2.535; // px per pt (8 px/mm, scaled to the ink width)
const pt = (v: number) => Math.round(v * SHEET_PT);

/**
 * "Frase del día" label: what the customer reads on the cup. The phrase is
 * centred both ways and autofits — three lines at 15 pt for a short one, down
 * to 8 pt for the longest the generator can produce.
 */
export function renderMessageLabel(input: MessageLabelInput): LabelRaster {
  const W = HEAD_WIDTH_PX;
  const H = LABEL_H_MM * PX_PER_MM;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  ctx.textAlign = "center";

  // Sheet origin: the 85 pt tall design centred in the 28 mm ink strip.
  const x0 = INK_LEFT;
  const y0 = Math.round((H - pt(85)) / 2);
  const left = x0 + pt(8);
  const right = x0 + pt(134);
  const innerW = right - left;
  const cx = Math.round((left + right) / 2);
  const top = y0 + pt(8);
  const bottom = y0 + pt(77);

  // handle — the only thing besides the phrase, pinned to the bottom
  const handle = (input.handle ?? "").trim().replace(/^@/, "");
  const handleSize = pt(6.4);
  if (handle) {
    ctx.font = `${handleSize}px ${monoFont()}`;
    ctx.fillText(fitOneLine(ctx, `@${handle}`, innerW), cx, bottom - handleSize);
  }

  // phrase — biggest size whose wrap fits the space above the handle
  const areaBottom = handle ? bottom - handleSize - pt(5) : bottom;
  const areaH = areaBottom - top;
  const text = input.text.replace(/\s+/g, " ").trim();
  let size = pt(15);
  let lines: string[] = [];
  const floor = pt(8);
  for (; size >= floor; size -= 1) {
    ctx.font = `bold ${size}px ${fraseFont()}`;
    const candidate = wrap(ctx, text, innerW);
    if (candidate.length <= 6 && candidate.length * Math.round(size * 1.2) <= areaH) {
      lines = candidate;
      break;
    }
  }
  if (!lines.length) {
    size = floor;
    ctx.font = `bold ${size}px ${fraseFont()}`;
    lines = wrap(ctx, text, innerW).slice(0, 6);
  }
  ctx.font = `bold ${size}px ${fraseFont()}`;
  const lh = Math.round(size * 1.2);
  let ty = top + Math.max(0, Math.round((areaH - lines.length * lh) / 2));
  for (const l of lines) {
    ctx.fillText(l, cx, ty);
    ty += lh;
  }
  ctx.textAlign = "left";

  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM, 96);
}

export interface DrinkLabelInput {
  /** Product name; uppercased and broken with the brand's apostrophe. */
  name: string;
  /** Lines of the outlined box, e.g. ["+7 DE ENERGÍA"]. Empty = no box. */
  spec?: string[];
  /** Short descriptor under the box ("suave, pa' quedarse un rato"). */
  desc?: string;
  /** Kicker on top, e.g. "CAFÉ PA'YO". */
  brand?: string;
  /** Whose cup it is; replaces the brand kicker with "PA' <NOMBRE>". */
  customer?: string;
}

// The drink label is the menu design: portrait, 30 × 50 mm. The stock is the
// same 50 × 30 mm roll, so it prints turned 90° — the design's height runs
// across the head and its width along the feed. Ink area: 45 × 28 mm.

/**
 * Break a product name the way the menu does: uppercase, at most `maxLines`
 * lines, and an apostrophe marking the break — inside a word it closes the
 * line ("TINT'" / "O"), between words it opens the next one ("LATTE" /
 * "'FRÍO"). Returns null when it can't be done at that width. Pure: takes a
 * measuring function, so it is unit-tested without a canvas.
 */
export function breakDrinkName(
  name: string,
  maxLines: number,
  maxW: number,
  width: (s: string) => number,
): string[] | null {
  const words = name.trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const lines: string[] = [];
  let cur = "";
  let tick = false; // the next line opens with an apostrophe

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const candidate = cur ? `${cur} ${w}` : `${tick ? "'" : ""}${w}`;
    if (width(candidate) <= maxW) {
      cur = candidate;
      tick = false;
      continue;
    }
    if (cur) {
      // Break between words: this line closes, the next opens with the tick.
      lines.push(cur);
      cur = "";
      tick = true;
      i--;
      if (lines.length >= maxLines) return null;
      continue;
    }
    // A single word too wide for the line: cut it and close with the tick.
    const head = tick ? "'" : "";
    let best = 0;
    for (let k = 1; k < w.length; k++) {
      if (width(`${head}${w.slice(0, k)}'`) <= maxW) best = k;
      else break;
    }
    if (!best) return null;
    lines.push(`${head}${w.slice(0, best)}'`);
    if (lines.length >= maxLines) return null;
    words[i] = w.slice(best);
    tick = false;
    i--;
  }
  if (cur) lines.push(cur);
  return lines.length <= maxLines ? lines : null;
}

/**
 * The menu label for one drink: brand kicker, rule, the name big, the
 * outlined box ("+7 DE ENERGÍA") and a one-liner. Drawn in portrait design
 * coordinates and rotated onto the landscape stock.
 */
export function renderDrinkLabel(input: DrinkLabelInput): LabelRaster {
  const W = HEAD_WIDTH_PX;
  const H = DRINK_W;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  ctx.textAlign = "left";

  ctx.save();
  // Portrait design space: x runs along the feed, y across the head.
  ctx.translate(INK_RIGHT, 0);
  ctx.rotate(Math.PI / 2);

  const M = 14;
  const innerW = DRINK_W - M * 2;

  // kicker + rule
  const who = (input.customer ?? "").replace(/\s+/g, " ").trim();
  if (who) {
    // A person's name: bigger than the brand it replaces, and it shrinks
    // before it truncates — a cut-off name is useless for handing a cup over.
    // Ladder: 16 → 10 px on the full name, then the first name alone, then
    // (last resort) the ellipsis.
    const ladder: Array<[number, string]> = [[16, "1.2px"], [14, "1.2px"], [13, "1px"], [11, "0.6px"], [10, "0.6px"]];
    const tryFit = (text: string): number | null => {
      for (const [px, track] of ladder) {
        ctx.font = `bold ${px}px ${monoFont()}`;
        setTracking(ctx, track);
        if (ctx.measureText(text).width <= innerW) return px;
      }
      return null;
    };
    let text = drinkKicker(who, input.brand);
    let px = tryFit(text);
    if (px === null && who.includes(" ")) {
      text = drinkKicker(who.split(" ")[0], input.brand);
      px = tryFit(text);
    }
    if (px === null) {
      px = 13;
      ctx.font = `bold 13px ${monoFont()}`;
      setTracking(ctx, "1px");
      text = fitOneLine(ctx, text, innerW);
    }
    // Sit the text just above the rule at y = 36 whatever the size.
    ctx.fillText(text, M, Math.max(8, Math.round(34 - px * 1.25)));
    setTracking(ctx, "0px");
  } else {
    const brand = drinkKicker(null, input.brand);
    if (brand) {
      ctx.font = `bold 13px ${monoFont()}`;
      setTracking(ctx, "1.4px");
      ctx.fillText(fitOneLine(ctx, brand, innerW), M, 14);
      setTracking(ctx, "0px");
    }
  }
  ctx.fillRect(M, 36, innerW, 3);

  // description, bottom-anchored
  const descLines: string[] = [];
  const desc = (input.desc ?? "").trim();
  if (desc) {
    ctx.font = `italic 13px ${monoFont()}`;
    for (const l of wrap(ctx, desc, innerW).slice(0, 2)) descLines.push(l);
  }
  const descLH = 17;
  const descTop = DRINK_H - 12 - descLines.length * descLH;
  if (descLines.length) {
    ctx.font = `italic 13px ${monoFont()}`;
    descLines.forEach((l, i) => ctx.fillText(l, M, descTop + i * descLH));
  }

  // box, above the description ("+7 DE ENERGÍA")
  const spec = (input.spec ?? []).filter((l) => l.trim());
  let boxTop = descTop - 14;
  if (spec.length) {
    ctx.font = `bold 13px ${monoFont()}`;
    const specLH = 16;
    const padX = 9;
    const padY = 7;
    const boxH = padY * 2 + spec.length * specLH - 2;
    const textW = Math.max(...spec.map((l) => ctx.measureText(l).width));
    const boxW = Math.min(innerW, textW + padX * 2);
    boxTop = descTop - 14 - boxH;
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 2;
    ctx.strokeRect(M + 1, boxTop + 1, boxW, boxH);
    spec.forEach((l, i) => ctx.fillText(l, M + 1 + padX, boxTop + padY + i * specLH));
  }

  // Name: the biggest size that still fits. The menu keeps names on two
  // lines, so three are only used when two can't hold the word at any size.
  const nameTop = 58;
  const nameH = boxTop - 12 - nameTop;
  let size = 54;
  let lines: string[] | null = null;
  for (const maxLines of [2, 3]) {
    for (size = 54; size >= 18; size -= 2) {
      ctx.font = `${size}px ${displayFont()}`;
      const candidate = breakDrinkName(input.name, maxLines, innerW, (t) => ctx.measureText(t).width);
      if (candidate && candidate.length * Math.round(size * 0.88) <= nameH) {
        lines = candidate;
        break;
      }
    }
    if (lines) break;
  }
  if (!lines) {
    size = 18;
    ctx.font = `${size}px ${displayFont()}`;
    lines = [fitOneLine(ctx, input.name.toUpperCase(), innerW)];
  }
  ctx.font = `${size}px ${displayFont()}`;
  const lh = Math.round(size * 0.88);
  // The display face carries deep internal leading; nudge the block up so it
  // reads centred in the space the menu leaves between rule and box.
  const blockH = lines.length * lh;
  let ty = nameTop + Math.max(0, Math.round((nameH - blockH) / 2)) - Math.round(size * 0.2);
  for (const l of lines) {
    ctx.fillText(l, M, ty);
    ty += lh;
  }

  ctx.restore();
  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM);
}

// ── cup labels (2 per drink, since 2026-11) ─────────────────────
// Drawn in the canvas's own coordinates: 756 × 454 px for 50 × 30 mm
// (15,12 px per mm) with a 40 / 36 px margin. The content box (676 × 386)
// is mapped at true size (8 dots per mm) into the 45 × 28 mm ink area,
// so the design's margins shrink to what the head can reach.
const CUP_DESIGN_PX_PER_MM = 15.12;
const CUP_S = PX_PER_MM / CUP_DESIGN_PX_PER_MM;
const CUP_PAD_X = 40;
const CUP_PAD_Y = 36;
const CUP_INNER_W = 756 - CUP_PAD_X * 2; // 676
const CUP_INNER_H = 454 - CUP_PAD_Y - 32; // 386
/** Light strokes of Delight Light are ~1 dot wide once scaled: burn the antialiased edge too. */
const CUP_THRESHOLD = 200;

type Img = CanvasImageSource & { width: number; height: number };

function cupCanvas(): { ctx: CanvasRenderingContext2D; W: number; H: number; toDevice: (x: number, y: number) => [number, number] } {
  const W = HEAD_WIDTH_PX;
  const H = LABEL_H_MM * PX_PER_MM;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  const ox = INK_LEFT - CUP_PAD_X * CUP_S;
  const oy = Math.round((H - CUP_INNER_H * CUP_S) / 2) - CUP_PAD_Y * CUP_S;
  ctx.setTransform(CUP_S, 0, 0, CUP_S, ox, oy);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  return { ctx, W, H, toDevice: (x, y) => [ox + x * CUP_S, oy + y * CUP_S] };
}

/** «maría alejandra» → «María Alejandra» (the canvas's text-transform: capitalize). */
export function capitalizeWords(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => (w ? w[0].toLocaleUpperCase("es") + w.slice(1) : w))
    .join(" ");
}

export interface CupNameLabelInput {
  /** Whose cup it is; empty prints «Pa' ti». */
  name: string;
  /** The house phrase of this cup. */
  frase: string;
  /** One of the brand hands (CUP_HANDS), drawn bottom-right. */
  hand?: Img | null;
  /** The print date (decides the season's decoration); defaults to now. */
  now?: Date;
  /** Seasonal line art drawn in the phrase space instead of the phrase. */
  arte?: Img | null;
}

/**
 * Label 1 of a cup («Letrero», 2026-12): «PA'» in a black pill and the name
 * in capitals, both in Nority (the name on one line or two, whichever prints
 * bigger), the phrase at the foot in Ink
 * Free and a hand of the brand in the bottom-right corner. In the Christmas
 * season a small Christmas tree sits next to «Pa'», snowflakes fall in the empty
 * top-right corner. Seasonal art (`arte`), when passed, takes the phrase's place.
 */
export function renderCupNameLabel(input: CupNameLabelInput): LabelRaster {
  const { ctx, W, H, toDevice } = cupCanvas();
  const L = CUP_PAD_X;
  const T = CUP_PAD_Y;
  const B = T + CUP_INNER_H; // 422

  // hand: 150 px wide, 40 px from the right edge, sitting on the bottom margin
  if (input.hand && input.hand.width > 0 && input.hand.height > 0) {
    const w = 150;
    const h = (w * input.hand.height) / input.hand.width;
    const [dx, dy] = toDevice(756 - CUP_PAD_X - w, B - h);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    stampMark(ctx, input.hand, dx, dy, Math.round(w * CUP_S), Math.round(h * CUP_S), HAND_THRESHOLD);
    ctx.restore();
  }

  // «PA'» in a black pill, white Nority: the brand's own word, read before the name
  const PILL_H = 54;
  ctx.textBaseline = "alphabetic";
  ctx.font = `30px ${nority()}`;
  const pa = ctx.measureText("PA'");
  const paCap = ctx.measureText("H").actualBoundingBoxAscent;
  const pillW = Math.round(pa.width + 40);
  ctx.beginPath();
  ctx.roundRect(L, T, pillW, PILL_H, PILL_H / 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.fillText("PA'", L + 20, T + (PILL_H + paCap) / 2);
  ctx.fillStyle = "#000";

  if (navidad(input.now ?? new Date())) drawChristmas(ctx);

  // the name in capitals, Nority: one line, or two at the word break (DOC. /
  // BIBIANA), whichever prints bigger, no wider than 505 px so it stays clear
  // of the hand. Placed by its cap height, so accents rise into the gap above.
  const NAME_W = 505;
  const NAME_TOP = T + 84;
  const name = (capitalizeWords(input.name) || "Ti").toLocaleUpperCase("es");
  const nombre = layoutName(name, (t, px) => {
    ctx.font = `${px}px ${nority()}`;
    return ctx.measureText(t).width;
  }, NAME_W);
  const size = nombre.size;
  ctx.font = `${size}px ${nority()}`;
  const cap = ctx.measureText("H").actualBoundingBoxAscent;
  const nameLh = Math.round(cap * 1.24);
  nombre.lines.forEach((l, i) => ctx.fillText(fitOneLine(ctx, l, NAME_W), L, NAME_TOP + cap + i * nameLh));
  ctx.textBaseline = "top";

  const nameBottom = NAME_TOP + (nombre.lines.length - 1) * nameLh + cap + 6;

  // seasonal art: in the phrase's place, bottom-left, as big as the space
  // under the name allows (520 px wide at most, clear of the hand)
  const arte = input.arte && input.arte.width > 0 && input.arte.height > 0 ? input.arte : null;
  if (arte) {
    const maxH = B - (nameBottom + 12);
    const k = Math.min(520 / arte.width, maxH / arte.height);
    const w = arte.width * k;
    const h = arte.height * k;
    const [dx, dy] = toDevice(L, B - h);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    stampMark(ctx, arte, dx, dy, Math.round(w * CUP_S), Math.round(h * CUP_S), HAND_THRESHOLD);
    ctx.restore();
  }

  // phrase: bottom-anchored, 520 px wide (clear of the hand), up to 3 lines
  const frase = arte ? "" : input.frase.replace(/\s+/g, " ").trim();
  if (frase) {
    // As big as the space under the name allows: 46 px down to 26 (was 34 → 22; owner 2026-11-18).
    let fs = 46;
    let lines: string[] = [];
    for (; fs >= 26; fs -= 2) {
      ctx.font = `${fs}px ${manuscrita()}`;
      lines = wrap(ctx, frase, 520);
      if (lines.length <= 3 && B - lines.length * Math.round(fs * 1.12) >= nameBottom + 8) break;
    }
    fs = Math.max(fs, 26); // nothing fit: keep the smallest size the lines were wrapped at
    ctx.font = `${fs}px ${manuscrita()}`;
    lines = lines.slice(0, 3);
    const lh = Math.round(fs * 1.12);
    let y = B - lines.length * lh;
    for (const l of lines) {
      ctx.fillText(l, L, y);
      y += lh;
    }
  }

  if (navidad(input.now ?? new Date())) watermarkYear(ctx, W, H, añoDeTemporada(input.now ?? new Date()));

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM, CUP_THRESHOLD);
}

/** The year the season greets: next year in November and December, this one in January. */
export function añoDeTemporada(now: Date): string {
  return String(now.getMonth() === 0 ? now.getFullYear() : now.getFullYear() + 1);
}

/** One dot every WATERMARK_STEP device pixels each way (≈ 6 % ink): there, but barely. */
const WATERMARK_STEP = 4;
/** No watermark dot this close (device px) to anything already printed, so text stays clean. */
const WATERMARK_CLEAR = 3;

/**
 * A watermark behind the whole label (owner, 2026-12-23): the year in Nority,
 * as big as the label, printed as a sparse grid of single dots — the printer
 * has no grey, so «opacity» is how few dots there are. Drawn last, only on
 * white paper and never next to ink, so the name and phrase read as before.
 */
function watermarkYear(ctx: CanvasRenderingContext2D, W: number, H: number, text: string): void {
  const mask = document.createElement("canvas");
  mask.width = W;
  mask.height = H;
  const m = mask.getContext("2d", { willReadFrequently: true });
  if (!m) return;
  m.fillStyle = "#000";
  m.textBaseline = "alphabetic";
  // stretched to fill the label edge to edge (Nority is wide and short, so
  // fitting the width alone would leave a band in the middle)
  const px = 200;
  m.font = `${px}px ${nority()}`;
  const mt = m.measureText(text);
  const tw = mt.width;
  const th = mt.actualBoundingBoxAscent + mt.actualBoundingBoxDescent;
  const sx = (W * 0.96) / tw;
  const sy = (H * 0.94) / th;
  m.setTransform(sx, 0, 0, sy, (W - tw * sx) / 2, (H - th * sy) / 2);
  m.fillText(text, 0, mt.actualBoundingBoxAscent);
  m.setTransform(1, 0, 0, 1, 0, 0);
  const md = m.getImageData(0, 0, W, H).data;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const inked = (x: number, y: number) => d[(y * W + x) * 4] < 128;
  const dots: Array<[number, number]> = [];
  for (let y = 0; y < H; y += WATERMARK_STEP) {
    // rows shifted by half a step, so the dots read as an even tint, not lines
    for (let x = (y / WATERMARK_STEP) % 2 ? WATERMARK_STEP / 2 : 0; x < W; x += WATERMARK_STEP) {
      if (md[(y * W + x) * 4 + 3] < 128) continue;
      let near = false;
      for (let dy = -WATERMARK_CLEAR; dy <= WATERMARK_CLEAR && !near; dy++) {
        for (let dx = -WATERMARK_CLEAR; dx <= WATERMARK_CLEAR; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < W && yy < H && inked(xx, yy)) { near = true; break; }
        }
      }
      if (!near) dots.push([x, y]);
    }
  }
  for (const [x, y] of dots) {
    const o = (y * W + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = 0;
  }
  ctx.putImageData(img, 0, 0);
  ctx.restore();
}

const NAME_MAX = 110;
const NAME_MAX_2 = 92; // two lines must leave room for the phrase
const NAME_MIN = 40;
const NAME_LINE_H = 1.02;

/**
 * How the name sits on the cup: one line as big as it fits (110 → 40 px), or
 * two lines broken between words when that prints bigger — «Doc. Bibiana»
 * becomes «Doc.» over «Bibiana». The break chosen is the one whose longer
 * line is shortest. `measure(text, px)` is the text's width at that size.
 */
export function layoutName(
  name: string,
  measure: (text: string, px: number) => number,
  maxW: number,
): { size: number; lines: string[] } {
  const largest = (lines: string[], start: number) => {
    for (let px = start; px >= NAME_MIN; px -= 2) if (lines.every((l) => measure(l, px) <= maxW)) return px;
    return 0;
  };
  const one = largest([name], NAME_MAX);
  const words = name.split(" ").filter(Boolean);
  let two: string[] | null = null;
  let twoSize = 0;
  if (words.length > 1) {
    const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
    two = splits.reduce((a, b) =>
      Math.max(...b.map((l) => measure(l, NAME_MAX_2))) < Math.max(...a.map((l) => measure(l, NAME_MAX_2))) ? b : a,
    );
    twoSize = largest(two, NAME_MAX_2);
  }
  if (one && one >= twoSize) return { size: one, lines: [name] };
  if (two && twoSize) return { size: twoSize, lines: two };
  // too long even on two lines: two lines at the floor, the rest cut with «…»
  return { size: NAME_MIN, lines: two ?? [name] };
}

/** The Christmas season on the cups: 1 November to 6 January (Reyes). */
export function navidad(d: Date): boolean {
  const m = d.getMonth();
  return m === 10 || m === 11 || (m === 0 && d.getDate() <= 6);
}

/**
 * Season trim in design units: two snowflakes in the top-right corner, above
 * the hand. Next to «PA'» there was a small tree, then «2027» (both gone
 * 2026-12-23: the year is the watermark now).
 */
function drawChristmas(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.lineCap = "round";
  // snowflakes: six arms with a pair of barbs each
  const flake = (fx: number, fy: number, r: number) => {
    ctx.lineWidth = Math.max(3, r / 7);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + dx * r, fy + dy * r);
      const bx = fx + dx * r * 0.55;
      const by = fy + dy * r * 0.55;
      for (const s of [1, -1]) {
        const b = a + (s * Math.PI) / 4;
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(b) * r * 0.35, by + Math.sin(b) * r * 0.35);
      }
      ctx.stroke();
    }
  };
  flake(684, 64, 26);
  flake(630, 130, 16);
  ctx.restore();
}

export interface CupDrinkLabelInput {
  /** Product name, as on the menu. */
  drink: string;
  /** This cup's one-use rating / points link. */
  url: string;
  /** The PA'YO mark, top-left. */
  icon?: Img | null;
  /** What was chosen on this cup beyond the default («Deslactosada · En leche»); "" for none. */
  opciones?: string;
  /** Points this cup's QR adds; the foot says «+N puntos» instead of «Escanéame» (owner, 2026-12-23). */
  puntos?: number;
}

/** The drink as the cup label writes it: all lowercase (owner, 2026-12-23). */
export function cupDrinkName(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLocaleLowerCase("es-CO");
}

const VOCAL = /[aeiouáéíóúü]/;
/** Pairs that stay together when a word is cut: «ch», «ll», «rr», «qu», and a consonant + l/r. */
function inseparable(a: string, b: string): boolean {
  const p = a + b;
  if (p === "ch" || p === "ll" || p === "rr" || p === "qu") return true;
  return /[bcdfgkpt]/.test(a) && (b === "l" || b === "r");
}

/**
 * Where a long word can be cut, between syllables (roughly Spanish rules):
 * before a lone consonant between vowels (gua|ná|ba|na), between two
 * consonants unless they go together (cap|puc|ci|no, gra|ni|za|do). Returns the
 * cut closest to the middle, at least 3 letters from each end; null when the
 * word has none.
 */
export function cutPoint(word: string): number | null {
  const cuts: number[] = [];
  for (let i = 3; i <= word.length - 3; i++) {
    const prev = word[i - 1], cur = word[i], next = word[i + 1] ?? "";
    const pv = VOCAL.test(prev), cv = VOCAL.test(cur), nv = VOCAL.test(next);
    if (pv && !cv && nv && !inseparable(cur, next)) cuts.push(i); // V|CV
    else if (!pv && !cv && !inseparable(prev, cur) && VOCAL.test(word[i - 2] ?? "") && (nv || inseparable(cur, next))) cuts.push(i); // VC|CV
  }
  if (!cuts.length) return null;
  const mid = word.length / 2;
  return cuts.reduce((best, c) => (Math.abs(c - mid) < Math.abs(best - mid) ? c : best));
}

/**
 * Lines for the drink on the cup label. Words are wrapped normally; a word
 * too wide for the column is cut between syllables and the halves joined by
 * the brand's apostrophe, like pa'yo — «cappu'» / «ccino» on two lines, or
 * «cappu'ccino» when both halves fit on one (owner, 2026-12-23).
 */
export function cupDrinkLines(text: string, maxW: number, measure: (s: string) => number, split: boolean): string[] {
  // tokens: [text, glued to the previous one]
  const tokens: Array<[string, boolean]> = [];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const c = split && measure(w) > maxW ? cutPoint(w) : null;
    if (c == null) tokens.push([w, false]);
    else tokens.push([w.slice(0, c) + "'", false], [w.slice(c), true]);
  }
  const out: string[] = [];
  let cur = "";
  for (const [t, glued] of tokens) {
    const trial = cur ? (glued ? cur + t : `${cur} ${t}`) : t;
    if (!cur || measure(trial) <= maxW) cur = trial;
    else {
      out.push(cur);
      cur = t;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** The call to scan on the drink label: the cup speaks, nothing else (owner, 2026-11-14). */
export const CUP_SCAN_HEAD = "Escanéame";

/** The foot of the drink label: the points the QR adds, or the call to scan when unknown. */
export function cupScanHead(puntos?: number): string {
  if (!puntos || puntos <= 0) return CUP_SCAN_HEAD;
  return `+${puntos} ${puntos === 1 ? "punto" : "puntos"}`;
}

/**
 * Label 2 of a cup: the PA'YO mark (large), the drink in Nority Display, all
 * lowercase (as big as it fits, three lines at most), the options
 * chosen on this cup, and at the foot the call to scan — «Escanéame» with a
 * hand-drawn arrow to the QR. On the right, the
 * cup's own QR as big as the label allows.
 */
export function renderCupDrinkLabel(input: CupDrinkLabelInput): LabelRaster {
  const { ctx, W, H, toDevice } = cupCanvas();
  const L = CUP_PAD_X;
  const T = CUP_PAD_Y;
  const B = T + CUP_INNER_H;
  const QR = 330;
  const colW = CUP_INNER_W - 28 - QR; // 318
  const qrLeft = 756 - CUP_PAD_X - QR;

  // mark: 170 px wide
  let y = T;
  if (input.icon && input.icon.width > 0 && input.icon.height > 0) {
    const w = 170;
    const h = (w * input.icon.height) / input.icon.width;
    const [dx, dy] = toDevice(L, T);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    stampMark(ctx, input.icon, dx, dy, Math.round(w * CUP_S), Math.round(h * CUP_S), HAND_THRESHOLD);
    ctx.restore();
    y = T + h + 10;
  }

  // «Escanéame» at the foot in Ink Free (not the heavy display face), with a hand-drawn arrow to the QR
  const headSize = 38;
  ctx.font = `${headSize}px ${manuscrita()}`;
  const headTop = B - headSize - 4;
  const head = cupScanHead(input.puntos);
  ctx.fillText(head, L, headTop);
  const headW = ctx.measureText(head).width;
  const x0 = L + headW + 12;
  const y0 = headTop + headSize * 0.6;
  const x1 = qrLeft - 6;
  const y1 = headTop - 6;
  if (x1 - x0 > 40) {
    ctx.save();
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(x0 + 26, y0 + 10, x1 - 20, y1 + 26, x1, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1 - 18, y1 - 2);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1 - 6, y1 + 18);
    ctx.stroke();
    ctx.restore();
  }

  // drink: in Nority Display, all lowercase (owner, 2026-12-23), 64 px down to 28, three lines at most
  const drink = cupDrinkName(input.drink);
  const opciones = (input.opciones ?? "").replace(/\s+/g, " ").trim();
  const room = headTop - 14 - y - (opciones ? 36 : 0);
  // whole words while the name stays readable (≥ 46 px); below that, cut the long words with «'»
  const fits = (ls: string[], sz: number) =>
    ls.length <= 3 && Math.max(0, ...ls.map((l) => ctx.measureText(l).width)) <= colW && ls.length * Math.round(sz * 1.08) <= room;
  let size = 64;
  let lines: string[] = [];
  let found = false;
  for (const [split, min] of [[false, 46], [true, 28]] as const) {
    for (size = 64; size >= min; size -= 2) {
      ctx.font = `${size}px ${nority()}`;
      lines = cupDrinkLines(drink, colW, (t) => ctx.measureText(t).width, split);
      if (fits(lines, size)) {
        found = true;
        break;
      }
    }
    if (found) break;
  }
  if (!found) size = 28;
  ctx.font = `${size}px ${nority()}`;
  if (!found) lines = cupDrinkLines(drink, colW, (t) => ctx.measureText(t).width, true);
  lines = lines.slice(0, 3).map((l) => fitOneLine(ctx, l, colW));
  const lh = Math.round(size * 1.08);
  lines.forEach((l, i) => ctx.fillText(l, L, y + i * lh));

  // what was chosen on this cup, right under the drink
  if (opciones) {
    ctx.font = `28px ${manuscrita()}`;
    ctx.fillText(fitOneLine(ctx, opciones, colW), L, y + lines.length * lh + 6);
  }

  // QR: whole dots per module, centred in the 330 × 386 box on the right
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const qr = createQr(input.url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const box = Math.floor(QR * CUP_S);
  const mod = Math.max(2, Math.floor(box / n));
  const qrPx = n * mod;
  const [bx, by] = toDevice(qrLeft, T);
  const qx = Math.round(bx + (box - qrPx) / 2);
  const qy = Math.round(by + (CUP_INNER_H * CUP_S - qrPx) / 2);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) ctx.fillRect(qx + c * mod, qy + r * mod, mod, mod);
    }
  }

  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM, CUP_THRESHOLD);
}

/**
 * Draw a piece of brand line art as pure black and white. The label burns
 * at the text threshold, which floods a drawing's thin white lines, so the
 * art is scaled and thresholded on its own first (lower by default, like
 * the QR label; higher for a bare line that should print heavy) and stamped
 * as is. Transparent pixels are paper.
 */
function stampMark(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  x: number,
  y: number,
  w: number,
  h: number,
  threshold: number = ICON_THRESHOLD,
): void {
  const stamp = document.createElement("canvas");
  stamp.width = w;
  stamp.height = h;
  const sx = stamp.getContext("2d", { willReadFrequently: true });
  if (!sx) return;
  sx.fillStyle = "#fff";
  sx.fillRect(0, 0, w, h);
  sx.imageSmoothingEnabled = true;
  sx.imageSmoothingQuality = "high";
  sx.drawImage(img, 0, 0, w, h);
  const px = sx.getImageData(0, 0, w, h);
  for (let i = 0; i < px.data.length; i += 4) {
    const lum = 0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2];
    const v = lum < threshold ? 0 : 255;
    px.data[i] = px.data[i + 1] = px.data[i + 2] = v;
    px.data[i + 3] = 255;
  }
  sx.putImageData(px, 0, 0);
  const smooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(stamp, Math.round(x), Math.round(y));
  ctx.imageSmoothingEnabled = smooth;
}

/** `letterSpacing` is Chromium-only; ignore it elsewhere. */
function setTracking(ctx: CanvasRenderingContext2D, value: string): void {
  try {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = value;
  } catch {
    /* not supported */
  }
}

/**
 * Brand sticker label ("Sticker PA'YO"): a black-and-white image scaled to
 * fit the ink area with its aspect ratio kept, centred, then thresholded
 * like every other label. White stays paper; black burns.
 */
export function renderImageLabel(img: CanvasImageSource & { width: number; height: number }): LabelRaster {
  const W = HEAD_WIDTH_PX;
  const H = LABEL_H_MM * PX_PER_MM;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas 2d context unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);

  const pad = 4;
  const boxW = INK_RIGHT - INK_LEFT - pad * 2;
  const boxH = H - pad * 2;
  const scale = Math.min(boxW / img.width, boxH / img.height);
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, INK_LEFT + pad + Math.round((boxW - w) / 2), pad + Math.round((boxH - h) / 2), w, h);
  // Artwork has thin white lines inside black shapes; burning only clearly
  // dark pixels keeps them from closing up when scaled down.
  return rasterize(ctx, W, H, TOP_OFFSET_MM * PX_PER_MM, 96);
}

/** Small self-test label used from the printer chip ("Probar impresora"). */
export function renderTestLabel(station?: string): LabelRaster {
  return renderOrderLabel({ name: "", folio: "PRUEBA", station, orgName: "comanda" });
}

// ── text fitting ────────────────────────────────────────────────
function fitOneLine(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t + "…";
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const trial = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(trial).width <= maxW || !cur) cur = trial;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Largest size (stepping down from `start`) at which text fits the box. */
function fitLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxH: number,
  start: number,
  floor: number,
  maxLines: number,
  fontTpl: string,
): { size: number; lines: string[] } {
  for (let size = start; size >= floor; size -= 2) {
    ctx.font = fontTpl.replace("{px}", String(size));
    const lines = wrap(ctx, text, maxW);
    const lineH = Math.round(size * 1.12);
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (lines.length <= maxLines && lineH * lines.length <= maxH && widest <= maxW) {
      return { size, lines };
    }
  }
  ctx.font = fontTpl.replace("{px}", String(floor));
  const lines = wrap(ctx, text, maxW).slice(0, maxLines);
  return { size: floor, lines };
}

// ── canvas → 1-bit rows ─────────────────────────────────────────
function rasterize(ctx: CanvasRenderingContext2D, w: number, h: number, offsetRows: number, threshold: number = THRESHOLD): LabelRaster {
  const { data } = ctx.getImageData(0, 0, w, h);
  const rows: Uint8Array[] = [];
  for (let i = 0; i < offsetRows; i++) rows.push(new Uint8Array(HEAD_WIDTH_BYTES));
  for (let y = 0; y < h; y++) {
    const line = new Uint8Array(HEAD_WIDTH_BYTES);
    const base = y * w * 4;
    for (let x = 0; x < w; x++) {
      const p = base + x * 4;
      // Alpha is always 255 here (opaque white fill), so plain luminance.
      const lum = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
      if (lum < threshold) line[x >> 3] |= 0x80 >> (x & 7);
    }
    rows.push(line);
  }
  return { width: w, height: rows.length, rows };
}
