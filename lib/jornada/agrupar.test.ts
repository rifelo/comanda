import { describe, expect, it } from "vitest";
import { deEstados, porSeccion } from "./agrupar";

const secs = [
  { id: "maq", nombre: "Máquina", orden: 1 },
  { id: "sal", nombre: "Salón", orden: 5 },
  { id: "ali", nombre: "Alimentos", orden: 2 },
];
const t = (id: string, seccion_id: string | null, due_time: string | null, order_index: number, estado = "alistamiento" as const) => ({ id, seccion_id, due_time, order_index, estado });

describe("porSeccion", () => {
  it("sections in the sede's order, tasks by hora límite then order; no section last", () => {
    const g = porSeccion([t("a", "sal", null, 1), t("b", "maq", "06:20", 3), t("c", "maq", "06:10", 9), t("d", null, null, 0), t("e", "maq", null, 1)], secs);
    expect(g.map((x) => x.nombre)).toEqual(["Máquina", "Salón", "Otras"]);
    expect(g[0].tasks.map((x) => x.id)).toEqual(["c", "b", "e"]);
  });
  it("a removed section's tasks go to «Otras»", () => {
    expect(porSeccion([t("a", "vieja", null, 1)], secs)[0].nombre).toBe("Otras");
  });
});

describe("deEstados", () => {
  it("filters by state", () => {
    const ts = [t("a", null, null, 0, "alistamiento"), { ...t("b", null, null, 0), estado: "cierre" as const }, { id: "c", order_index: 0 }];
    expect(deEstados(ts, ["cierre", "ultimo_pedido"]).map((x) => x.id)).toEqual(["b"]);
  });
});
