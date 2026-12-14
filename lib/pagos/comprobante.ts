/**
 * «Pago de turnos»: the weekly pay receipt (one Letter page per barista).
 * Moved from .e2e/pagos/comprobante.mjs with the owner-approved design kept
 * as is: cream page, brand icon top-left, table grouped by day (a day with two
 * turnos = two sub-rows), advances as red rows, «Total a pagar» in yellow, no
 * signatures. Pure: data → HTML; lib/pagos/pdf.ts turns it into a PDF.
 */

export type TurnoComprobante = {
  dia: string; // «Lunes»
  fecha: string; // «30 de noviembre»
  turno: string;
  horario: string; // «6:00 a. m. – 1:30 p. m.»
  horas: number;
  tipo?: "auxiliar";
};

export type AdelantoComprobante = { concepto?: string; fecha?: string; monto: number };
/** The person's share of the weekly team pool (lib/pagos/comisiones.ts). */
export type ComisionComprobante = { concepto: string; detalle?: string; monto: number };

export type DatosComprobante = {
  persona: string;
  cargo?: string;
  semana: string; // «30 nov al 6 dic de 2026»
  fechaPago: string; // «7 dic 2026»
  formaPago?: string;
  tarifa: number;
  turnos: TurnoComprobante[];
  nota?: string;
  adelantos?: AdelantoComprobante[];
  comisiones?: ComisionComprobante[];
};

/** Fonts (base64 woff2) and the brand icon SVG, loaded by the server (lib/pagos/pdf.ts). */
export type RecursosComprobante = {
  nority: string;
  dela: string;
  delightLight: string;
  delightBold: string;
  icono: string;
};

/** `bruto` = turnos + comisiones; `neto` = bruto − adelantos. */
export type Totales = { horas: number; turnos: number; comision: number; bruto: number; descuento: number; neto: number };

const pesos = (n: number) => "$" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const horasTxt = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",") + " h";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function totales(d: DatosComprobante): Totales {
  const horas = Math.round(d.turnos.reduce((s, t) => s + t.horas, 0) * 100) / 100;
  const turnos = Math.round(d.turnos.reduce((s, t) => s + t.horas * d.tarifa, 0));
  const comision = (d.comisiones ?? []).reduce((s, c) => s + c.monto, 0);
  const bruto = turnos + comision;
  const descuento = (d.adelantos ?? []).reduce((s, a) => s + a.monto, 0);
  return { horas, turnos, comision, bruto, descuento, neto: bruto - descuento };
}

export function htmlComprobante(d: DatosComprobante, r: RecursosComprobante): string {
  const { horas: totalHoras, turnos: total, comision, descuento, neto } = totales(d);
  const adelantos = d.adelantos ?? [];
  const comisiones = (d.comisiones ?? []).filter((c) => c.monto > 0);

  // Two roles (team vote, 2026-12-07): «Barista» and «Barista auxiliar» (tipo "auxiliar"). Same hourly rate.
  const nAux = d.turnos.filter((t) => t.tipo === "auxiliar").length;
  const nBar = d.turnos.length - nAux;
  const cargo = d.cargo ?? (nAux && nBar ? "Barista y barista auxiliar" : nAux ? "Barista auxiliar" : "Barista");
  const resumen =
    nAux && nBar
      ? `${d.turnos.length} turnos<span class="mix"> · ${nBar} de barista y ${nAux} de auxiliar</span>`
      : `${d.turnos.length} ${d.turnos.length === 1 ? "turno" : "turnos"}${nAux ? " de auxiliar" : ""}`;

  // One row per day; a day with several turnos shows one sub-row per turno (the day cell spans them).
  const dias: Array<{ dia: string; fecha: string; turnos: TurnoComprobante[] }> = [];
  for (const t of d.turnos) {
    const last = dias[dias.length - 1];
    if (last && last.fecha === t.fecha) last.turnos.push(t);
    else dias.push({ dia: t.dia, fecha: t.fecha, turnos: [t] });
  }
  const filas = dias
    .map((g) =>
      g.turnos
        .map(
          (t, i) => `
  <tr class="${i < g.turnos.length - 1 ? "parte" : "fin"}">
    ${i === 0 ? `<td class="dia" rowspan="${g.turnos.length}"><b>${esc(g.dia)}</b><span>${esc(g.fecha)}</span></td>` : ""}
    <td>${esc(t.turno)}<span>${esc(t.horario)}</span></td>
    <td class="n">${horasTxt(t.horas)}</td>
    <td class="n">${pesos(t.horas * d.tarifa)}</td>
  </tr>`,
        )
        .join(""),
    )
    .join("");
  const vacio = d.turnos.length ? "" : `<tr class="fin"><td colspan="4"><span>No cerraste turnos esta semana.</span></td></tr>`;
  const icono = r.icono.replace(/^<\?xml[^>]*>\s*/, "").replace(/<svg /, '<svg class="icono" ');

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Pago de turnos · ${esc(d.persona)}</title><style>
@font-face { font-family: "Nority"; src: url(data:font/woff2;base64,${r.nority}) format("woff2"); }
@font-face { font-family: "Dela"; src: url(data:font/woff2;base64,${r.dela}) format("woff2"); }
@font-face { font-family: "Delight"; font-weight: 300; src: url(data:font/woff2;base64,${r.delightLight}) format("woff2"); }
@font-face { font-family: "Delight"; font-weight: 700; src: url(data:font/woff2;base64,${r.delightBold}) format("woff2"); }
@page { size: Letter; margin: 0; }
:root { --amarillo: #f1a900; --crema: #f9f7e8; --cafe: #502b1c; --tenue: #6b5a4f; --pale: #fcefcb; --linea: #e8e0cf; }
* { box-sizing: border-box; margin: 0; }
body { font-family: "Delight", sans-serif; font-weight: 300; font-synthesis: none; color: var(--cafe); font-size: 12pt; line-height: 1.35; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: 8.5in; height: 10.98in; overflow: hidden; display: flex; flex-direction: column; background: var(--crema); }
header { padding: 0.5in 0.7in 0; display: flex; justify-content: space-between; align-items: flex-end; }
header .icono { height: 0.95in; width: auto; display: block; }
header .doc { text-align: right; }
header .doc h1 { font-family: "Nority"; font-weight: 400; font-size: 26pt; line-height: 0.95; text-transform: uppercase; }
header .doc p { margin-top: 8px; font-size: 11.5pt; color: var(--tenue); }
main { padding: 0.35in 0.7in 0.3in; flex: 1; }
.ficha { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 0 26px; padding: 0.28in 0; border-top: 1px solid var(--linea); border-bottom: 1px solid var(--linea); }
.ficha div + div { padding-left: 0; }
.lbl { font-weight: 700; font-size: 8.5pt; letter-spacing: 0.1em; text-transform: uppercase; color: var(--tenue); }
.val { font-family: "Dela"; font-size: 14pt; margin-top: 3px; line-height: 1.2; }
.sub { font-size: 10.5pt; color: var(--tenue); margin-top: 2px; }
h2 { font-family: "Dela"; font-weight: 400; font-size: 12.5pt; margin: 0.3in 0 0.12in; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-weight: 700; font-size: 8.5pt; letter-spacing: 0.1em; text-transform: uppercase; color: var(--tenue); padding: 0 0 7px; border-bottom: 1px solid var(--linea); }
td { padding: 7px 0 6px; border-bottom: 1px solid var(--linea); vertical-align: top; }
td span { display: block; font-size: 10.5pt; color: var(--tenue); }
td b { font-weight: 700; }
tbody tr.parte td:not(.dia) { border-bottom: 1px dashed var(--linea); }
tbody td.dia { border-bottom: 1px solid var(--linea); }
td.n { font-family: "Dela"; font-size: 10.5pt; padding-top: 11px; }
.n { text-align: right; white-space: nowrap; }
tfoot .mix { display: inline; font-weight: 300; font-size: inherit; }
tfoot td { border-bottom: 0; padding-top: 12px; font-weight: 700; }
.total { margin-top: 0.22in; background: var(--amarillo); border-radius: 14px; padding: 0.24in 0.32in; display: flex; justify-content: space-between; align-items: center; }
.total .lbl { color: var(--cafe); }
.total .calc { font-size: 11.5pt; margin-top: 3px; }
.total .monto { font-family: "Dela"; font-size: 30pt; line-height: 1; }
.liq { margin-top: 0.06in; width: 100%; }
.liq td { padding: 7px 0; border-bottom: 1px solid var(--linea); }
.liq td span { display: inline; margin-left: 6px; }
.liq .menos td.n { color: var(--late, #a3341f); }
.liq .mas td.n { color: #2f6b3a; }
.nota { margin-top: 0.2in; font-size: 10.5pt; color: var(--tenue); }
footer { margin: 0 0.7in; padding: 0 0 0.4in; font-size: 9.5pt; color: var(--tenue); display: flex; justify-content: space-between; }
</style></head><body><div class="page">
<header>
  ${icono}
  <div class="doc"><h1>Pago de turnos</h1><p>Semana del ${esc(d.semana)}</p></div>
</header>
<main>
  <section class="ficha">
    <div><p class="lbl">Barista</p><p class="val">${esc(d.persona)}</p><p class="sub">${esc(cargo)}</p></div>
    <div><p class="lbl">Fecha de pago</p><p class="val">${esc(d.fechaPago)}</p>${d.formaPago ? `<p class="sub">${esc(d.formaPago)}</p>` : ""}</div>
    <div><p class="lbl">Valor de la hora</p><p class="val">${pesos(d.tarifa)}</p></div>
  </section>
  <h2>Turnos de la semana</h2>
  <table>
    <thead><tr><th>Día</th><th>Turno</th><th class="n">Horas</th><th class="n">Valor</th></tr></thead>
    <tbody>${filas}${vacio}</tbody>
    <tfoot><tr><td colspan="2">${resumen}</td><td class="n">${horasTxt(totalHoras)}</td><td class="n">${pesos(total)}</td></tr></tfoot>
  </table>
  ${
    descuento || comisiones.length
      ? `<table class="liq"><tbody>
    ${comisiones.map((c) => `<tr class="mas"><td>${esc(c.concepto)}${c.detalle ? `<span>${esc(c.detalle)}</span>` : ""}</td><td class="n">+${pesos(c.monto)}</td></tr>`).join("")}
    ${adelantos.map((a) => `<tr class="menos"><td>${esc(a.concepto ?? "Adelanto")}${a.fecha ? `<span>${esc(a.fecha)}</span>` : ""}</td><td class="n">−${pesos(a.monto)}</td></tr>`).join("")}
  </tbody></table>`
      : ""
  }
  <section class="total">
    <div><p class="lbl">Total a pagar</p><p class="calc">${
      descuento || comision
        ? `${pesos(total)}${comision ? ` + ${pesos(comision)} de comisiones` : ""}${descuento ? ` − ${pesos(descuento)} de ${adelantos.length === 1 ? "adelanto" : "adelantos"}` : ""}`
        : `${horasTxt(totalHoras)} × ${pesos(d.tarifa)} la hora`
    }</p></div>
    <p class="monto">${pesos(neto)}</p>
  </section>
  <p class="nota">${esc(d.nota ?? "Si algún turno u hora no coincide con lo que trabajaste, avísanos para revisarlo.")}</p>
</main>
<footer><span>Café Pa' Yo · Yopal, Casanare</span><span>Comprobante de pago de turnos</span></footer>
</div></body></html>`;
}

// ── From the database to the receipt ─────────────────────────────────────

const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const MES_CORTO = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

function partes(yyyyMMdd: string) {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

export function sumarDias(yyyyMMdd: string, n: number): string {
  const { y, m, d } = partes(yyyyMMdd);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Monday of the week before the one `hoy` falls in (the week a Monday receipt pays). */
export function semanaAnterior(hoy: string): string {
  const { dow } = partes(hoy);
  return sumarDias(hoy, -((dow + 6) % 7) - 7);
}

/** «30 nov al 6 dic de 2026» / «7 al 13 dic de 2026». */
export function semanaTxt(lunes: string): string {
  const a = partes(lunes);
  const b = partes(sumarDias(lunes, 6));
  const ini = a.m === b.m ? `${a.d}` : `${a.d} ${MES_CORTO[a.m - 1]}${a.y !== b.y ? ` de ${a.y}` : ""}`;
  return `${ini} al ${b.d} ${MES_CORTO[b.m - 1]} de ${b.y}`;
}

/** «7 dic 2026». */
export function fechaCorta(yyyyMMdd: string): string {
  const { y, m, d } = partes(yyyyMMdd);
  return `${d} ${MES_CORTO[m - 1]} ${y}`;
}

/** «6:00 a. m.», «12:00 m.» (noon), «1:30 p. m.» from "HH:MM[:SS]". */
export function horaTxt(t: string): string {
  const [h, mi] = t.split(":").map(Number);
  if (h === 12 && !mi) return "12:00 m.";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mi || 0).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
}

export type TurnoSemana = { date: string; nombre: string; inicio: string; fin: string };

/** Turno names that make the shift an «auxiliar» one (mesas, pedidos y caja). */
export const esAuxiliar = (nombre: string) => /auxiliar/i.test(nombre);

/** The receipt's turno rows, by date then start time. Hours = template fin − inicio. */
export function filasTurnos(turnos: ReadonlyArray<TurnoSemana>, horas: (inicio: string, fin: string) => number): TurnoComprobante[] {
  return [...turnos]
    .sort((a, b) => a.date.localeCompare(b.date) || a.inicio.localeCompare(b.inicio))
    .map((t) => {
      const { d, m, dow } = partes(t.date);
      return {
        dia: DIAS[dow],
        fecha: `${d} de ${MESES[m - 1]}`,
        turno: t.nombre,
        horario: `${horaTxt(t.inicio)} – ${horaTxt(t.fin)}`,
        horas: horas(t.inicio, t.fin),
        ...(esAuxiliar(t.nombre) ? { tipo: "auxiliar" as const } : {}),
      };
    });
}
