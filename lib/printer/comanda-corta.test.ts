import { describe, expect, it } from "vitest";
import { ingredientesDeBarra, juntarIguales, nombreDeBarra, opcionesDeBarra } from "./comanda-corta";
import { capasDesdeReceta } from "./ticket";

const corta = (r: Parameters<typeof ingredientesDeBarra>[0], mods?: string[]) => ingredientesDeBarra(r, mods).map((x) => `${x.cantidad} ${x.nombre}`.trim());

describe("comanda corta", () => {
  it("shows only the options that change how the drink is made", () => {
    expect(opcionesDeBarra(["Entera", "12 oz", "Antes de las 9", "Precio grupo (−$1.000)"])).toEqual([]);
    expect(opcionesDeBarra(["Deslactosada", "16 oz", "En agua"])).toEqual(["Deslactosada", "16 oz", "En agua"]);
  });

  it("names without brands or notes", () => {
    for (const [de, a] of [
      ["Leche entera Gran Vía · Texturizada, hasta llenar el vaso", "Leche"], ["Leche deslactosada Gran Vía · Deslactosada", "Leche deslactosada"],
      ["Leche en polvo", "Leche en polvo"], ["Café Okana · Espresso doble", "Café"], ["Espresso doble (café)", "Espresso doble"],
      ["Syrup de vainilla Monin", "Syrup de vainilla"], ["Cold foam tradicional 30 g", "Cold foam"], ["Cold foam de arándanos · Cold foam de arándanos 30 g", "Cold foam de arándanos"],
      ["Limones · 1 tapita, al final", "tapita de limón"], ["Limones", "Limón"], ["Agua tónica Mil 976 OCEAN · Una botella", "Agua tónica"],
    ]) expect(nombreDeBarra(de)).toBe(a);
  });

  it("drops cup, labels, ice, lid and straw; keeps the amounts in pouring order", () => {
    const r = (name: string, qty: number, unit: string, note: string | null = null) => ({ name, qty, unit, note });
    const capas = capasDesdeReceta([
      r("Vaso PET 12 oz", 1, "und"), r("Etiqueta térmica Niimbot 30×50", 2, "etiqueta"), r("Hielo", 130, "g"), r("Leche condensada", 15, "g"),
      r("Leche entera Gran Vía", 200, "ml"), r("Té Chai latte Qfcol", 15, "g"), r("Pitillo de papel negro", 1, "und"),
    ]);
    expect(corta({ capas })).toEqual(["15 g Leche condensada", "200 ml Leche", "15 g Té Chai latte"]);
  });

  it("keeps the ice of blended drinks, which is measured", () => {
    const capas = capasDesdeReceta([{ name: "Hielo", qty: 50, unit: "g", note: "Primero, en la licuadora" }, { name: "Pulpa de mora", qty: 1, unit: "und", note: null }]);
    expect(corta({ capas })).toEqual(["50 g Hielo", "1 Pulpa de mora"]);
  });

  it("free text: its amount in the column, and «Solo con» only for who asked", () => {
    const capas = [{ n: 5, capa: "Protagonista", lineas: [{ texto: "Agua caliente 20 ml" }] }, { n: 7, capa: "Decoración", lineas: [{ texto: "Solo con «Caramelo»: hilo de caramelo" }] }];
    expect(corta({ capas })).toEqual(["20 ml Agua caliente"]);
    expect(corta({ capas }, ["Caramelo"])).toEqual(["20 ml Agua caliente", "Hilo de caramelo"]);
  });

  it("the preparation of an option still prints", () => {
    expect(corta({ capas: [{ n: 4, capa: "Cuerpo", lineas: [], nota: "Mezclar un poco con el fondo · Canela: Espolvorear al final" }] })).toEqual(["Canela: Espolvorear al final"]);
  });

  it("joins identical drinks and keeps different ones apart", () => {
    const b = (nombre: string, cliente?: string, cantidad = 1, modificadores: string[] = []) => ({ nombre, cantidad, modificadores, pasos: [], ...(cliente ? { cliente } : {}) });
    const j = juntarIguales([b("Tinto", "Juan"), b("Latte", "Luis"), b("Tinto", "Marta", 2), b("Latte", "Ana", 1, ["Deslactosada"])]);
    expect(j.map((x) => `${x.cantidad} ${x.nombre} ${x.cliente}`)).toEqual(["3 Tinto Juan, Marta ×2", "1 Latte Luis", "1 Latte Ana"]);
    expect(juntarIguales([b("Tinto", "Ana", 2)])[0]).toMatchObject({ cantidad: 2, cliente: "Ana" });
  });
});
