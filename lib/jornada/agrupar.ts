/**
 * The local's tasks grouped for the screens (pure, tested in agrupar.test.ts):
 * by section in the sede's order, each section's tasks by «hora límite» then
 * template order. Tasks without a section go last under «Otras».
 */
import type { EstadoTarea } from "@/lib/types";
import { minutos } from "./estado";

export type SeccionLite = { id: string; nombre: string; orden: number };
export type TareaLite = { id: string; seccion_id?: string | null; estado?: EstadoTarea | null; due_time?: string | null; order_index: number };
export type Grupo<T> = { key: string; nombre: string; tasks: T[] };

export const OTRAS = "Otras";

export function porSeccion<T extends TareaLite>(tasks: readonly T[], secciones: readonly SeccionLite[]): Grupo<T>[] {
  const orden = [...secciones].sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, "es"));
  const conocida = new Set(orden.map((s) => s.id));
  const porHora = (a: T, b: T) => {
    const x = minutos(a.due_time);
    const y = minutos(b.due_time);
    const fx = Number.isFinite(x) ? x : Infinity;
    const fy = Number.isFinite(y) ? y : Infinity;
    return (fx === fy ? 0 : fx < fy ? -1 : 1) || a.order_index - b.order_index;
  };
  const out: Grupo<T>[] = [];
  for (const s of orden) {
    const ts = tasks.filter((t) => t.seccion_id === s.id).sort(porHora);
    if (ts.length) out.push({ key: s.id, nombre: s.nombre, tasks: ts });
  }
  const resto = tasks.filter((t) => !t.seccion_id || !conocida.has(t.seccion_id)).sort(porHora);
  if (resto.length) out.push({ key: "otras", nombre: OTRAS, tasks: resto });
  return out;
}

/** Only the tasks of the given states. */
export function deEstados<T extends TareaLite>(tasks: readonly T[], estados: readonly EstadoTarea[]): T[] {
  return tasks.filter((t) => !!t.estado && estados.includes(t.estado));
}
