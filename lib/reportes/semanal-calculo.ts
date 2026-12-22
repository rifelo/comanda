import { fechaCorta, semanaTxt, sumarDias } from "@/lib/pagos/comprobante";
import { COMISIONES, parteDelEquipo, type ResultadoComisiones } from "@/lib/pagos/comisiones";
import { EMOJIS } from "./emojis";

/** Pure numbers of the weekly team report (lib/reportes/semanal.ts reads the rows, semanal-html.ts draws them). */

export type VentaFila = { id: string; t: number; canal: string | null; order_type: string | null; se_lo_llevamos: boolean | null; customer_names: string[] | null; d: string; h: string };
export type ItemFila = { orden_id: string; name: string; q: number; cat: string | null };
export type SemanaVentas = { w: string; n: number; t: number; dias: number };
export type SemanaCalif = { w: string; n: number; prom: number; cinco: number; cli: number };
/** A closed paid turno: who, its hours and when the person really started (null = nobody marked it). */
export type TurnoFila = { n: string; d: string; i: string; f: string; a: string | null; caja: boolean };
export type Resena = { d: string; e: number; n: string | null; s: string | null; b: string | null };
export type FilasSemana = {
  lunes: string;
  ventas: VentaFila[];
  items: ItemFila[];
  semanas: SemanaVentas[];
  calificaciones: SemanaCalif[];
  escaneos: { n: number; u: number };
  turnos: TurnoFila[];
  resenas: Resena[];
  /** Ratings with a real comment since the first one. */
  conTexto: number;
  comision: ResultadoComisiones;
  historiaComisiones: Array<{ lunes: string; torta: number; vasos: number; total: number }>;
  equipo: string[];
};

const sum = <T,>(x: readonly T[], f: (y: T) => number) => x.reduce((s, y) => s + f(y), 0);
const min = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const BEBIDAS = new Set(["caliente", "frío", "jugos", "envasadas", "kombucha"]);
const COMIDA = new Set(["postres", "salados"]);

export const primerNombre = (n: string) => (n.trim().split(/\s+/)[0] || "Barista").replace(/^Andres$/i, "Andrés");
export const lista = (l: string[]) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} y ${l.at(-1)}`);
export const semanaCorta = (lunes: string) => semanaTxt(lunes).replace(/ de \d{4}$/, "");

/** Customer text the report's fonts can draw: Latin letters and the emojis we ship; the rest goes. */
export function limpiar(t: string | null | undefined): string {
  const con = new Set(EMOJIS);
  return [...(t ?? "").normalize("NFKC").replace(/\.{3}/g, "…")]
    .filter((c) => con.has(c) || /[\p{Script=Latin}\p{N}\p{P}\s$+=<>|~^`´×÷°]/u.test(c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
/** A real comment, not just «.» or «…». */
export const dice = (t: string | null | undefined) => [...limpiar(t)].some((c) => /[\p{L}\p{N}]/u.test(c) || EMOJIS.includes(c));

export type Bloque = { d: string; nombre: "Mañana" | "Tarde y noche"; corte: string; gente: string[]; pedidos: number; total: number };

/**
 * Sales by turno. The day is cut where its last register turno starts (the
 * Noche); on a day with a single register turno it is one block. The people are
 * those who had started and share at least an hour with the block.
 */
export function bloquesPorTurno(ventas: VentaFila[], turnos: TurnoFila[], dias: string[]): Bloque[] {
  return dias.flatMap((d) => {
    const cajas = turnos.filter((t) => t.d === d && t.caja).sort((a, b) => a.i.localeCompare(b.i));
    const corte = cajas.length > 1 ? cajas.at(-1)!.i : "24:00";
    const partes: Array<[Bloque["nombre"], string, string]> = [["Mañana", "00:00", corte]];
    if (corte !== "24:00") partes.push(["Tarde y noche", corte, "24:00"]);
    return partes.map(([nombre, a, b]) => {
      const os = ventas.filter((o) => o.d === d && o.h >= a && o.h < b);
      const junto = (t: TurnoFila) => Math.min(t.f <= t.i ? 1440 : min(t.f), min(b)) - Math.max(min(t.a ?? t.i), min(t.i), min(a));
      const gente = [...new Set(turnos.filter((t) => t.d === d && junto(t) >= 60).map((t) => primerNombre(t.n)))];
      return { d, nombre, corte, gente, pedidos: os.length, total: sum(os, (o) => o.t) };
    });
  });
}

function masPedidos(items: ItemFila[], cats: Set<string>, k: number): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const i of items) if (cats.has((i.cat ?? "").toLowerCase())) m.set(i.name, (m.get(i.name) ?? 0) + i.q);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es")).slice(0, k);
}

export function resumirSemana(f: FilasSemana) {
  const total = sum(f.ventas, (o) => o.t);
  const actual = f.semanas.find((s) => s.w === f.lunes);
  if (!actual || !f.ventas.length) throw new Error("La semana no tiene ventas.");
  if (actual.t !== total) throw new Error("Las ventas de la semana no cuadran.");
  const anterior = f.semanas.find((s) => s.w === sumarDias(f.lunes, -7)) ?? null;
  const fechas = [...new Set(f.ventas.map((o) => o.d))].sort();
  const dias = fechas.map((d) => ({ d, t: sum(f.ventas.filter((o) => o.d === d), (o) => o.t) }));
  const porDia = total / dias.length;
  const grande = f.ventas.reduce((a, b) => (b.t > a.t ? b : a));
  const suyos = new Map<string, number>();
  for (const i of f.items) if (i.orden_id === grande.id) suyos.set(i.name, (suyos.get(i.name) ?? 0) + i.q);
  const bloques = bloquesPorTurno(f.ventas, f.turnos, fechas);
  if (sum(bloques, (b) => b.total) !== total) throw new Error("Las ventas por turno no cuadran.");
  const manana = bloques.filter((b) => b.nombre === "Mañana");
  const calif = f.calificaciones.find((c) => c.w === f.lunes && c.n > 0) ?? null;
  if ((calif?.n ?? 0) !== f.resenas.length) throw new Error("Las reseñas de la semana no cuadran.");
  const nTotal = sum(f.calificaciones, (c) => c.n);
  return {
    lunes: f.lunes,
    semana: semanaTxt(f.lunes),
    total,
    pedidos: f.ventas.length,
    porPedido: total / f.ventas.length,
    porDia,
    anterior,
    cambio: anterior?.t ? Math.round((total / anterior.t - 1) * 100) : null,
    puesto: f.semanas.filter((s) => s.t > total).length + 1,
    recordDia: f.semanas.length > 1 && f.semanas.every((s) => s.w === f.lunes || s.t / s.dias < porDia),
    dias,
    semanas: [...f.semanas].sort((a, b) => b.w.localeCompare(a.w)),
    bebidas: masPedidos(f.items, BEBIDAS, 10),
    comida: masPedidos(f.items, COMIDA, 10),
    grande: {
      t: grande.t,
      d: grande.d,
      h: grande.h,
      personas: grande.customer_names?.length ?? 0,
      items: [...suyos].sort((a, b) => b[1] - a[1]).slice(0, 8),
      gente: bloques.find((b) => b.d === grande.d && (b.nombre === "Mañana") === grande.h < b.corte)?.gente ?? [],
    },
    horas: Array.from({ length: 24 }, (_, h) => f.ventas.filter((o) => Number(o.h.slice(0, 2)) === h).length),
    whatsapp: f.ventas.filter((o) => o.canal === "whatsapp").length,
    llevados: f.ventas.filter((o) => o.order_type === "domicilio" || o.se_lo_llevamos).length,
    bloques,
    manana: { total: sum(manana, (b) => b.total), pedidos: sum(manana, (b) => b.pedidos) },
    comision: f.comision,
    conTorta: f.comision.torta / COMISIONES.porPedido,
    vasos: f.comision.vasos / COMISIONES.porVaso,
    partes: [...f.equipo].map(primerNombre).sort((a, b) => a.localeCompare(b, "es")).map((n) => ({ n, m: parteDelEquipo(f.comision.total, f.equipo.length) })),
    historiaComisiones: f.historiaComisiones,
    calif,
    calificaciones: f.calificaciones.filter((c) => c.n > 0).sort((a, b) => b.w.localeCompare(a.w)),
    promedioTotal: nTotal ? sum(f.calificaciones, (c) => c.prom * c.n) / nTotal : 0,
    nTotal,
    conTexto: f.conTexto,
    escaneos: f.escaneos,
    resenas: f.resenas,
    estrellas: [5, 4, 3, 2, 1].map((e) => [e, f.resenas.filter((r) => r.e === e).length] as [number, number]),
  };
}
export type ResumenSemana = ReturnType<typeof resumirSemana>;

/** The words of the report: quotes picked from the week's comments and tips for the next one. */
export type NotasSemana = {
  resumenGusta: string;
  gusta: Array<[string, string]>;
  atencion: [string, string] | null;
  /** Quote, who said it, what to do about it. */
  mejorar: [string, string, string] | null;
  semana: string[];
};

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
export const diaSemana = (d: string) => DIAS[new Date(`${d}T12:00:00Z`).getUTCDay()];
/** Who said it, always built here from the rating itself (the AI never writes names). */
export const autor = (r: Resena) => [limpiar(r.n) || "Un cliente", r.b ? limpiar(r.b) : null].filter(Boolean).join(" · ");

/** «1 de cada N» for a share. */
const deCada = (parte: number, todo: number) => (parte > 0 ? `1 de cada ${Math.max(1, Math.round(todo / parte))}` : "ninguno");

/** Facts the AI may use for the tips; also what its numbers are checked against. */
export function hechos(r: ResumenSemana): string {
  return [
    `Ventas: ${r.pedidos} pedidos${r.cambio === null ? "" : `, ${Math.abs(r.cambio)} % ${r.cambio >= 0 ? "más" : "menos"} en plata que la semana anterior`}.`,
    `Pedidos con bebida y torta o pastel de pollo (dan comisión): ${r.conTorta}, o sea ${deCada(r.conTorta, r.pedidos)}.`,
    `Vasos con QR: ${r.escaneos.n}; escaneados: ${r.escaneos.u}, o sea ${deCada(r.escaneos.u, r.escaneos.n)}.`,
    r.calif ? `Calificaciones: ${r.calif.n}, ${r.calif.cinco} de 5 estrellas.` : "Nadie calificó esta semana.",
    `Lo más pedido: ${r.bebidas.slice(0, 3).map(([n]) => n).join(", ")}${r.comida.length ? `; pa' comer: ${r.comida.slice(0, 3).map(([n]) => n).join(", ")}` : ""}.`,
  ].join("\n");
}

const plano = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The quote is the customer's own words: every piece between «[…]» appears in the comment. */
export function citaFiel(cita: string, comentario: string | null): boolean {
  const base = ` ${plano(comentario ?? "")} `;
  const trozos = cita.split(/\[?(?:…|\.\.\.)\]?/).map(plano).filter(Boolean);
  return trozos.length > 0 && trozos.every((t) => base.includes(` ${t} `));
}
const numeros = (t: string) => t.match(/\d+(?:[.,]\d+)*/g) ?? [];
/** No figure in the text that is not in the facts. */
export const sinCifrasNuevas = (t: string, datos: string) => {
  const ok = new Set(numeros(datos));
  return numeros(t).every((n) => ok.has(n));
};

export function metasBase(r: ResumenSemana): string[] {
  return [
    `Ofrece torta o pastel de pollo con cada bebida${r.conTorta ? `: lo llevó ${deCada(r.conTorta, r.pedidos)} pedidos` : ""}.`,
    `Invita a escanear el QR del vaso${r.escaneos.u ? `: se escaneó ${deCada(r.escaneos.u, r.escaneos.n)}` : ""}.`,
    "Sigue las medidas de la receta, pa’ que cada bebida sepa igual siempre.",
  ];
}

export type NotasIA = {
  resumenGusta: string;
  gusta: Array<{ resena: number; cita: string }>;
  atencion: { resena: number; cita: string } | null;
  mejorar: { resena: number; cita: string; consejo: string } | null;
  metas: string[];
};

/** Turns the AI's picks into the report's words, dropping any quote or figure that isn't real. Without AI: the comments as they are. */
export function armarNotas(r: ResumenSemana, ia: NotasIA | null): NotasSemana {
  const datos = hechos(r);
  const texto = (t: string | null | undefined, max: number) => {
    const x = limpiar(t);
    return x && x.length <= max && sinCifrasNuevas(x, datos) ? x : null;
  };
  const cita = (c: { resena: number; cita: string } | null | undefined): { q: string; r: Resena } | null => {
    const de = c ? r.resenas[c.resena] : undefined;
    return c && de && c.cita.length <= 140 && citaFiel(c.cita, de.s) ? { q: limpiar(c.cita).replace(/^(\[…\]\s*)+|(\s*\[…\])+$/g, ""), r: de } : null;
  };
  const vistas = new Set<string>();
  const nueva = (q: string) => !vistas.has(plano(q)) && !!vistas.add(plano(q));

  const mejorar = cita(ia?.mejorar);
  const atencion = cita(ia?.atencion);
  if (mejorar) nueva(mejorar.q);
  if (atencion) nueva(atencion.q);
  let gusta = (ia?.gusta ?? []).map(cita).filter((c): c is { q: string; r: Resena } => !!c && c.r.e >= 4 && nueva(c.q));
  if (!gusta.length) {
    gusta = r.resenas
      .filter((x) => x.e === 5 && dice(x.s) && limpiar(x.s).length >= 6 && limpiar(x.s).length <= 60)
      .sort((a, b) => limpiar(b.s).length - limpiar(a.s).length)
      .map((x) => ({ q: limpiar(x.s), r: x }))
      .filter((c) => nueva(c.q));
  }
  const metas = (ia?.metas ?? []).map((m) => texto(m, 130)).filter((m): m is string => !!m);
  return {
    resumenGusta: texto(ia?.resumenGusta, 180) ?? "Esto dijeron los clientes esta semana.",
    gusta: gusta.slice(0, 4).map((c) => [c.q, autor(c.r)]),
    atencion: atencion ? [atencion.q, `${autor(atencion.r)}, el ${diaSemana(atencion.r.d)}`] : null,
    mejorar: mejorar ? [mejorar.q, autor(mejorar.r), texto(ia?.mejorar?.consejo, 170) ?? "Revisemos la receta de esta bebida entre todos."] : null,
    semana: metas.length === 3 ? metas : metasBase(r),
  };
}

export const generadoTxt = (iso: string) => fechaCorta(new Date(Date.parse(iso) - 5 * 3600_000).toISOString().slice(0, 10));
