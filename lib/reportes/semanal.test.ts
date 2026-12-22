import { describe, expect, it } from "vitest";
import { armarNotas, bloquesPorTurno, citaFiel, limpiar, resumirSemana, type FilasSemana, type Resena, type TurnoFila, type VentaFila } from "./semanal-calculo";
import { htmlReporte } from "./semanal-html";

const L = "2026-12-14";
const venta = (id: string, d: string, h: string, t: number, x: Partial<VentaFila> = {}): VentaFila => ({ id, d, h, t, canal: null, order_type: null, se_lo_llevamos: false, customer_names: null, ...x });
const turno = (n: string, d: string, i: string, f: string, caja = true, a: string | null = i): TurnoFila => ({ n, d, i, f, a, caja });
const resena = (e: number, s: string | null, n: string | null = "Ana"): Resena => ({ d: L, e, n, s, b: "Tinto" });
const filas = (x: Partial<FilasSemana> = {}): FilasSemana => ({
  lunes: L,
  ventas: [venta("a", L, "08:00", 10000), venta("b", L, "15:00", 30000, { canal: "whatsapp" })],
  items: [{ orden_id: "b", name: "Tinto", q: 3, cat: "Caliente" }, { orden_id: "b", name: "Torta <de> pan", q: 1, cat: "Postres" }],
  semanas: [{ w: "2026-12-07", n: 4, t: 80000, dias: 6 }, { w: L, n: 2, t: 40000, dias: 1 }],
  calificaciones: [{ w: L, n: 2, prom: 4.5, cinco: 1, cli: 2 }],
  escaneos: { n: 8, u: 2 },
  turnos: [turno("Estiben X", L, "06:00", "13:00"), turno("Pipe", L, "12:30", "20:00"), turno("Andres", L, "14:00", "17:00", false)],
  resenas: [resena(5, "Muy rico el café"), resena(4, "A veces es más amargo")],
  conTexto: 2,
  comision: { dias: [{ fecha: L, pedidos: 2, conTorta: 1, vasos: 1, total: 800 }], torta: 500, vasos: 300, total: 800 },
  historiaComisiones: [{ lunes: L, torta: 500, vasos: 300, total: 800 }],
  equipo: ["Estiben X", "Pipe", "Andres"],
  ...x,
});

describe("resumirSemana", () => {
  it("cuadra ventas, turnos y partes", () => {
    const r = resumirSemana(filas());
    expect(r).toMatchObject({ total: 40000, pedidos: 2, cambio: -50, puesto: 2, recordDia: true, whatsapp: 1, conTorta: 1, vasos: 1, manana: { total: 10000, pedidos: 1 } });
    expect(r.partes).toEqual([{ n: "Andrés", m: 266 }, { n: "Estiben", m: 266 }, { n: "Pipe", m: 266 }]);
    expect(r.grande.gente).toEqual(["Pipe", "Andrés"]);
  });
  it("no sigue si algo no cuadra", () => {
    expect(() => resumirSemana(filas({ semanas: [{ w: L, n: 2, t: 1, dias: 1 }] }))).toThrow();
    expect(() => resumirSemana(filas({ resenas: [] }))).toThrow();
  });
});

describe("bloquesPorTurno", () => {
  it("un solo turno de caja es todo el día; quien no alcanza una hora no cuenta", () => {
    const b = bloquesPorTurno([venta("a", L, "18:00", 5)], [turno("Pipe", L, "08:00", "19:00"), turno("Ana", L, "09:00", "12:00", false, "11:30")], [L]);
    expect(b).toEqual([{ d: L, nombre: "Mañana", corte: "24:00", gente: ["Pipe"], pedidos: 1, total: 5 }]);
  });
});

describe("notas", () => {
  it("una cita son las palabras del cliente", () => {
    expect(citaFiel("Muy rico […] café", "muy RICO el cafe!")).toBe(true);
    expect(citaFiel("Muy rico el tinto", "Muy rico el café")).toBe(false);
    expect(citaFiel("[…]", "Muy rico")).toBe(false);
  });
  it("descarta citas inventadas, cifras nuevas y metas incompletas", () => {
    const n = armarNotas(resumirSemana(filas()), {
      resumenGusta: "El 99 % ama el café",
      gusta: [{ resena: 0, cita: "El mejor del mundo" }, { resena: 7, cita: "x" }],
      atencion: null,
      mejorar: { resena: 1, cita: "A veces es más amargo", consejo: "Mide 18 g siempre" },
      metas: ["Una", "Vende 40 tortas", "Tres"],
    });
    expect(n.resumenGusta).toBe("Esto dijeron los clientes esta semana.");
    expect(n.gusta).toEqual([["Muy rico el café", "Ana · Tinto"]]);
    expect(n.mejorar).toEqual(["A veces es más amargo", "Ana · Tinto", "Revisemos la receta de esta bebida entre todos."]);
    expect(n.semana).toHaveLength(3);
    expect(n.semana[0]).toContain("1 de cada 2");
  });
  it("limpia lo que las letras no pueden dibujar", () => expect(limpiar(" Rico…  ☕ 好 ")).toBe("Rico… ☕"));
});

describe("htmlReporte", () => {
  const rec = { nority: "", dela: "", delightLight: "", delightBold: "", icono: "", emojis: "" };
  it("escapa el texto de los clientes", () => {
    const r = resumirSemana(filas({ resenas: [resena(5, "<script>x</script>", "<b>Ana"), resena(4, null)] }));
    const h = htmlReporte(r, armarNotas(r, null), rec);
    expect(h).not.toContain("<script>");
    expect(h).toContain("Torta &lt;de&gt; pan");
    expect(h.match(/class="fila"/g)).toHaveLength(2);
  });
  it("aguanta una semana sin calificaciones, bebidas ni semana anterior", () => {
    const r = resumirSemana(filas({ items: [], resenas: [], calificaciones: [], escaneos: { n: 0, u: 0 }, turnos: [], equipo: [], semanas: [{ w: L, n: 2, t: 40000, dias: 1 }], historiaComisiones: [], comision: { dias: [], torta: 0, vasos: 0, total: 0 } }));
    const h = htmlReporte(r, armarNotas(r, null), rec);
    expect(h).toContain("Esta semana nadie calificó");
    expect(h).not.toMatch(/undefined|NaN|Infinity/);
  });
});
