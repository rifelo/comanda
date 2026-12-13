/** What each count of the drawer was for (caja_cierres.tipo, migs 0116/0117), as the team and the owner read it. */
export const TIPO_CONTEO_LABEL: Record<"entrega" | "cierre" | "revision", string> = {
  entrega: "Cambio de turno",
  cierre: "Cierre del día",
  revision: "Revisión",
};

export const tipoConteo = (t: string | null | undefined): string => TIPO_CONTEO_LABEL[(t as keyof typeof TIPO_CONTEO_LABEL) ?? "cierre"] ?? TIPO_CONTEO_LABEL.cierre;
