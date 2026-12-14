/**
 * Consignaciones: each «Cierre del día» leaves a sobre (contado − base) that
 * the barista admin deposits, all of it, into the Nequi through a Bancolombia
 * corresponsal. The app adds up the sobres not deposited yet (from
 * `desde`, the day the app took over from the paper series that ended at #5)
 * and numbers each consignación. Pure: no database here.
 */

export const CONSIGNACION = {
  desde: "2026-12-14",
  primerNumero: 6,
  donde: "Corresponsal Bancario Bancolombia",
  cuenta: "Nequi",
  numero: "310 605 9758",
} as const;

export const DESTINO_TXT = `${CONSIGNACION.cuenta} ${CONSIGNACION.numero}`;

export type Sobre = { cierreId: string; fecha: string; hasta: string; quien: string | null; monto: number };

export type Consignacion = {
  id: string;
  numero: number;
  sobres: number;
  monto: number;
  destino: string;
  donde: string;
  fotoPath: string | null;
  nota: string | null;
  quien: string | null;
  hechaAt: string;
  cantidadSobres: number;
};

/** The sobre of a close: what left the drawer above tomorrow's base (never negative). */
export const montoSobre = (contado: number, baseDejada: number) => Math.max(0, contado - baseDejada);

export const siguienteNumero = (ultimo: number | null) => Math.max(CONSIGNACION.primerNumero, (ultimo ?? 0) + 1);

export const totalSobres = (s: ReadonlyArray<Pick<Sobre, "monto">>) => s.reduce((a, x) => a + x.monto, 0);

/** Why a consignación can't be saved, or null. The amount may differ from the sobres only with a note. */
export function errorConsignacion(c: { sobres: number; monto: number; nota: string; cantidad: number }): string | null {
  if (!c.cantidad) return "No hay sobres por consignar.";
  if (!Number.isFinite(c.monto) || c.monto <= 0) return "Escribe cuánto consignaste.";
  if (c.monto !== c.sobres && c.nota.trim().length < 10) return "Consignaste un valor distinto al de los sobres: explica por qué.";
  return null;
}
