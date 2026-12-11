/** Client-safe info about turno tasks tied to other work (template_tasks.vinculo, mig 0084, 0115). */
import type { VinculoTarea } from "@/lib/types";

export type Vinculo = VinculoTarea;

export const VINCULOS: Record<Vinculo, { label: string; href: string; ayuda: string; boton: string }> = {
  verificar_insumos: {
    label: "Verificación de insumos",
    href: "/turno/inventario/verificar",
    ayuda: "Se marca sola al terminar «Verificar insumos» en Inventario. Toca para ir.",
    boton: "Verificar",
  },
  arqueo_entrega: {
    label: "Mini-arqueo",
    href: "/turno/caja",
    ayuda: "Se marca solo cuando quien sale hace el arqueo de entrega en Caja. Toca para ir.",
    boton: "Ir a Caja",
  },
  base_verificada: {
    label: "Base verificada",
    href: "/turno/caja",
    ayuda: "Se marca sola cuando quien entra cuenta y confirma la base en Caja. Toca para ir.",
    boton: "Ir a Caja",
  },
};

export function esVinculo(v: unknown): v is Vinculo {
  return typeof v === "string" && v in VINCULOS;
}
