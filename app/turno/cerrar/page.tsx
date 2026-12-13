import { redirect } from "next/navigation";

/**
 * The guided «Abrir el turno» / «Cerrar el turno» were removed
 * (docs/independizar/PLAN.md): the turno starts and ends in «Turnos», the
 * caja is counted in «Caja», the tasks live in «Tareas». Old links land on Hoy.
 */
export default function Page() {
  redirect("/turno");
}
