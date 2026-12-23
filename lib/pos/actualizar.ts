// When the POS may reload itself to pick up a new deploy. Pure and tested;
// the hook is app/pos/pos-update.ts.

export interface EstadoActualizar {
  /** The deploy the page loaded with, and the one the server runs now. */
  cargada: string | null;
  servidor: string | null;
  /** Nothing on the ticket, nothing waiting to be sent, on the main screen. */
  carritoVacio: boolean;
  outboxVacio: boolean;
  enPantallaPrincipal: boolean;
  /** Milliseconds since the last touch, key or click. */
  quietoMs: number;
}

/** Two minutes untouched: long enough for the labels of the last sale to print. */
export const QUIETO_MS = 2 * 60_000;

export function debeRecargar(e: EstadoActualizar): boolean {
  if (!e.cargada || !e.servidor || e.cargada === e.servidor) return false;
  return e.carritoVacio && e.outboxVacio && e.enPantallaPrincipal && e.quietoMs >= QUIETO_MS;
}
