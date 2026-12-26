import type { RecetaInfo } from "./ticket";
import type { ComandaBebida, ComandaProporcion } from "./tirillas";

/**
 * The bar comanda without what is the same every time (owner, 26-dic-2026):
 * no cup, labels, lid or straw, no obvious operations, no brands, no prep notes, no
 * default options. What stays is what the order decides and the amounts,
 * each with its numbered layer (2 Fondo, 3 Cuerpo, 4 Hielo…; the owner asked
 * to keep them), drawn like the cup: read from the bottom up. The full recipe is on the
 * recipe sheet of the POS (hold the product).
 */

/** What every drink of its kind already has, or only the price needs. */
const OPCION_DE_SIEMPRE = /^(entera|12\s*oz|antes de las 9|precio grupo\b.*)$/i;
export const opcionesDeBarra = (mods: readonly string[]): string[] => mods.filter((m) => !OPCION_DE_SIEMPRE.test(m.trim()));

const MARCAS = /\s*\b(gran v[ií]a|okana|qfcol|monin|bubbols|geniality|corona baileys instant[aá]neo|nescaf[eé] fina selecci[oó]n|mil 976 ocean|friopak)(?![\p{L}])/giu;

/** «Leche entera Gran Vía · Fría» → «Leche»; «Café Okana · Espresso doble» → «Café». */
export function nombreDeBarra(texto: string): string {
  const [nombre, ...notas] = texto.split(" · ");
  if (/^lim[oó]n/i.test(nombre)) return notas.some((n) => /tapita/i.test(n)) ? "tapita de limón" : "Limón";
  const n = nombre
    .replace(/\s*\([^)]*\)/g, "")
    .replace(MARCAS, "")
    .replace(/^leche entera( fr[ií]a)?$/i, "Leche")
    .replace(/^(cold foam) tradicional\b.*$/i, "$1")
    .replace(/^(cold foam .*?)\s+\d+ g$/i, "$1")
    .replace(/^hilo de .+ en zigzag$/i, "Hilo zigzag")
    .replace(/\s+/g, " ")
    .trim();
  return n || nombre.trim();
}

/** The syrups with a pump at the bar: one push = 10 ml (owner, 26-dic-2026). */
const CON_PUMP = /^(syrup|sirope|jarabe) de (caramelo|vainilla)\b/i;
const ML_POR_PUMP = 10;
/** «20 ml» of syrup de caramelo → «2 pumps». An amount that isn't whole pumps stays in ml. */
export function enPumps(p: ComandaProporcion): ComandaProporcion {
  const ml = CON_PUMP.test(p.nombre) ? /^(\d+) ml$/.exec(p.cantidad) : null;
  const n = ml ? Number(ml[1]) / ML_POR_PUMP : 0;
  return n >= 1 && Number.isInteger(n) ? { ...p, cantidad: `${n} pump${n === 1 ? "" : "s"}` } : p;
}

/**
 * The espresso by its name, without grams (owner, 26-dic-2026): the house
 * doses are 10 g = sencillo, 18 g = doble. Any other dose is not a house
 * espresso (the Tinto's 9,5 g) and keeps its grams.
 */
const ESPRESSO: Record<string, string> = { "10 g": "Espresso sencillo", "18 g": "Espresso doble" };
export function comoEspresso(p: ComandaProporcion): ComandaProporcion {
  const nombre = /^(caf[eé]|espresso( sencillo| doble)?)$/i.test(p.nombre) ? ESPRESSO[p.cantidad] : undefined;
  return nombre ? { ...p, cantidad: "", nombre, fuerte: true } : p;
}
/** Stock counts half a lime per drink (2 tapitas each); the cup always gets one. */
const unaTapita = (p: ComandaProporcion): ComandaProporcion => (p.nombre === "tapita de limón" ? { ...p, cantidad: "1" } : p);
const deBarra = (p: ComandaProporcion) => unaTapita(comoEspresso(enPumps(p)));

/**
 * The only operations worth printing (owner, 26-dic-2026): skipping one spoils
 * the drink. Verter, Extraer, Batir, Decorar… go without saying. «Licuar» is
 * for the whole drink, so it goes next to its options (seLicua).
 */
const ACCIONES_CLAVE = ["Mezclar", "Disolver", "Texturizar"];
const accionClave = (ops = ""): string | undefined =>
  ops.split(" + ").filter((x) => ACCIONES_CLAVE.includes(x)).join(" y ").toLowerCase() || undefined;
export const seLicua = (r: Pick<RecetaInfo, "capas">): boolean => !!r.capas?.some((c) => /^licuar\b/i.test(c.grupo ?? ""));

/**
 * Pouring order → the cup as it looks (owner, 26-dic-2026): what goes in first
 * is at the bottom, inside a layer too. The layer's name stays on its top line.
 */
export function comoEnElVaso(lineas: readonly ComandaProporcion[]): ComandaProporcion[] {
  const capas: ComandaProporcion[][] = [];
  for (const l of lineas) {
    if (l.capa || !capas.length) capas.push([l]);
    else capas[capas.length - 1].push(l);
  }
  return capas.reverse().flatMap((ls) => {
    const capa = ls[0].capa;
    return [...ls].reverse().map((l, i) => ({ ...l, capa: i === 0 ? capa : undefined }));
  });
}

/** The amounts of one drink, one per line, from the top of the cup to the bottom. */
export function ingredientesDeBarra(r: Pick<RecetaInfo, "capas" | "extras" | "proporciones">, mods: readonly string[] = []): ComandaProporcion[] {
  if (!r.capas) return (r.proporciones ?? []).map((p) => deBarra({ cantidad: p.cantidad, nombre: nombreDeBarra(p.nombre) }));
  const out: ComandaProporcion[] = [];
  for (const c of r.capas) {
    // Vaso and Cierre: cup, labels, lid, straw.
    if (c.n === 1 || c.n === 8) continue;
    const desde = out.length;
    for (const l of c.lineas) {
      let texto = l.texto;
      // «Solo con «Caramelo»: hilo de caramelo…» is only for who asked for it.
      const solo = /^solo con «([^»]+)»:\s*(.+)$/i.exec(texto);
      if (solo) {
        if (!mods.includes(solo[1])) continue;
        texto = solo[2][0].toUpperCase() + solo[2].slice(1);
      }
      // «Agua caliente 20 ml» (free text) → its amount in the amounts column.
      const libre = l.cantidad ? null : /^(\D+?)\s+(\d[\d,]*\s*(?:ml|g))$/i.exec(texto);
      // «Hielo» is already the layer's name: only how much.
      if (c.n === 4 && /^(hielo\b|⅔)/i.test(texto)) {
        out.push({ cantidad: l.cantidad ?? "", nombre: l.cantidad ? "" : texto.replace(/^hielo( en cubos)?( hasta)?\s*/i, "").replace("⅔", "2/3") });
        continue;
      }
      out.push(libre ? { cantidad: libre[2], nombre: libre[1] } : { cantidad: l.cantidad ?? "", nombre: nombreDeBarra(texto) });
    }
    // Only what an option asks to do; the drink's own technique is on the sheet.
    const nota = (c.nota ?? "").split(" · ").filter((x) => x && !/^mezclar un poco/i.test(x)).join(" · ");
    if (nota) out.push({ cantidad: "", nombre: nota });
    if (out.length > desde) {
      const accion = accionClave(c.ops);
      out[desde] = { ...out[desde], capa: { n: c.n, nombre: c.capa }, ...(accion ? { nota: accion } : {}) };
    }
  }
  for (const x of r.extras ?? []) {
    const linea = { cantidad: x.cantidad, nombre: nombreDeBarra(x.nombre) };
    if (!/^(syrup|sirope|jarabe)\b/i.test(linea.nombre)) { out.push(linea); continue; }
    // A flavour asked for goes with the Fondo, where the house puts its syrups.
    const fondo = out.findIndex((l) => l.capa?.n === 2);
    if (fondo < 0) out.unshift({ ...linea, capa: { n: 2, nombre: "Fondo" } });
    else {
      const sigue = out.findIndex((l, i) => i > fondo && l.capa);
      out.splice(sigue < 0 ? out.length : sigue, 0, linea);
    }
  }
  return comoEnElVaso(out.map(deBarra));
}

/** The same drink made the same way prints once: «3× Tinto», with everyone it is for. */
export function juntarIguales(bebidas: readonly ComandaBebida[]): ComandaBebida[] {
  const por = new Map<string, ComandaBebida & { para: string[] }>();
  for (const b of bebidas) {
    const k = JSON.stringify([b.nombre, [...b.modificadores].sort(), b.proporciones ?? [], b.pasos]);
    const quien = b.cliente ? (b.cantidad > 1 ? `${b.cliente} ×${b.cantidad}` : b.cliente) : null;
    const ya = por.get(k);
    if (!ya) por.set(k, { ...b, para: quien ? [quien] : [] });
    else {
      ya.cantidad += b.cantidad;
      if (quien) ya.para.push(quien);
    }
  }
  return [...por.values()].map(({ para, ...b }) => {
    const { cliente, ...resto } = b;
    // One line for one person keeps the plain name: the count is already in front.
    return para.length > 1 ? { ...resto, cliente: para.join(", ") } : para.length ? { ...resto, cliente: cliente ?? para[0] } : resto;
  });
}
