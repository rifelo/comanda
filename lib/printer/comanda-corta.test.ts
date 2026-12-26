import { describe, expect, it } from "vitest";
import { comoEspresso, enPumps, ingredientesDeBarra, juntarIguales, nombreDeBarra, opcionesDeBarra, seLicua } from "./comanda-corta";
import { capasDesdeReceta } from "./ticket";

const corta = (r: Parameters<typeof ingredientesDeBarra>[0], mods?: string[]) => ingredientesDeBarra(r, mods).map((x) => `${x.capa ? `${x.capa.n} ${x.capa.nombre}: ` : ""}${`${x.cantidad} ${x.nombre}`.trim()}${x.nota ? ` · ${x.nota}` : ""}`);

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
      ["Limones · 1 tapita, al final", "tapita de limón"], ["Limones", "Limón"], ["Hilo de caramelo en zigzag", "Hilo zigzag"], ["Agua tónica Mil 976 OCEAN · Una botella", "Agua tónica"],
    ]) expect(nombreDeBarra(de)).toBe(a);
  });

  it("drops cup, labels, lid and straw; keeps each amount with its numbered layer", () => {
    const r = (name: string, qty: number, unit: string, note: string | null = null) => ({ name, qty, unit, note });
    const capas = capasDesdeReceta([
      r("Vaso PET 12 oz", 1, "und"), r("Etiqueta térmica Niimbot 30×50", 2, "etiqueta"), r("Hielo", 130, "g"), r("Leche condensada", 15, "g"),
      r("Leche entera Gran Vía", 200, "ml"), r("Té Chai latte Qfcol", 15, "g"), r("Pitillo de papel negro", 1, "und"),
    ]);
    expect(corta({ capas })).toEqual(["5 Protagonista: 15 g Té Chai latte · disolver", "4 Hielo: 130 g", "3 Cuerpo: 200 ml Leche · mezclar", "2 Fondo: 15 g Leche condensada"]);
  });

  it("names the layer once, on its top line; ice as ⅔ or in grams", () => {
    const capas = capasDesdeReceta([{ name: "Hielo", qty: 50, unit: "g", note: "Primero, en la licuadora" }, { name: "Pulpa de mora", qty: 1, unit: "und", note: null }, { name: "Cafe Okana", qty: 18, unit: "g", note: null }]);
    expect(corta({ capas })).toEqual(["5 Protagonista: Espresso doble", "1 Pulpa de mora", "4 Hielo: 50 g"]);
    for (const texto of ["Hielo en cubos hasta ⅔ del vaso", "⅔ del vaso"]) expect(corta({ capas: [{ n: 4, capa: "Hielo", lineas: [{ texto }] }] })).toEqual(["4 Hielo: 2/3 del vaso"]);
  });

  it("syrups with a pump go in pumps of 10 ml; the rest stays in ml", () => {
    const p = (cantidad: string, nombre: string) => enPumps({ cantidad, nombre }).cantidad;
    expect(p("20 ml", "Syrup de caramelo")).toBe("2 pumps");
    expect(p("10 ml", "Syrup de caramelo")).toBe("1 pump");
    expect(p("20 ml", "Syrup de vainilla")).toBe("2 pumps");
    expect(p("25 ml", "Syrup de caramelo")).toBe("25 ml");
    expect(p("20 ml", "Syrup de arándanos")).toBe("20 ml");
    expect(p("20 ml", "Leche")).toBe("20 ml");
  });

  it("espresso by name without grams; other doses keep them", () => {
    const e = (cantidad: string, nombre: string) => { const r = comoEspresso({ cantidad, nombre }); return `${r.cantidad} ${r.nombre}`.trim(); };
    expect(e("18 g", "Café")).toBe("Espresso doble");
    expect(e("18 g", "Espresso doble")).toBe("Espresso doble");
    expect(e("10 g", "Café")).toBe("Espresso sencillo");
    expect(e("9,5 g", "Café")).toBe("9,5 g Café");
    expect(e("10 g", "Café instantáneo")).toBe("10 g Café instantáneo");
  });

  it("prints only the key operations", () => {
    const una = (ops: string) => corta({ capas: [{ n: 3, capa: "Cuerpo", ops, lineas: [{ cantidad: "1", texto: "X" }, { cantidad: "2", texto: "Y" }] }] });
    expect(una("Verter + Mezclar")).toEqual(["3 Cuerpo: 2 Y", "1 X · mezclar"]);
    expect(una("Texturizar")).toEqual(["3 Cuerpo: 2 Y", "1 X · texturizar"]);
    expect(una("Extraer + Verter")).toEqual(["3 Cuerpo: 2 Y", "1 X"]);
    expect(seLicua({ capas: [{ n: 4, capa: "Hielo", lineas: [], grupo: "Licuar · hasta que no queden trozos" }] })).toBe(true);
    expect(seLicua({ capas: [{ n: 4, capa: "Hielo", lineas: [] }] })).toBe(false);
  });

  it("reads like the cup: hot drinks with milk keep the espresso at the bottom", () => {
    const r = (name: string, qty: number, unit: string) => ({ name, qty, unit, note: null });
    expect(corta({ capas: capasDesdeReceta([r("Leche entera Gran Vía", 250, "ml"), r("Cafe Okana", 18, "g")]) })).toEqual(["3 Cuerpo: 250 ml Leche · texturizar", "5 Protagonista: Espresso doble"]);
  });

  it("a flavour asked for goes in the Fondo, over what is already there", () => {
    const extras = [{ cantidad: "20 ml", nombre: "Syrup de vainilla Monin" }];
    const cuerpo = { n: 3, capa: "Cuerpo", lineas: [{ cantidad: "150 ml", texto: "Leche" }] };
    expect(corta({ capas: [{ n: 2, capa: "Fondo", lineas: [{ cantidad: "20 g", texto: "Leche condensada" }] }, cuerpo], extras })).toEqual(["3 Cuerpo: 150 ml Leche", "2 Fondo: 2 pumps Syrup de vainilla", "20 g Leche condensada"]);
    expect(corta({ capas: [cuerpo], extras })).toEqual(["3 Cuerpo: 150 ml Leche", "2 Fondo: 2 pumps Syrup de vainilla"]);
  });

  it("free text: its amount in the column, and «Solo con» only for who asked", () => {
    const capas = [{ n: 5, capa: "Protagonista", lineas: [{ texto: "Agua caliente 20 ml" }] }, { n: 7, capa: "Decoración", lineas: [{ texto: "Solo con «Caramelo»: hilo de caramelo" }] }];
    expect(corta({ capas })).toEqual(["5 Protagonista: 20 ml Agua caliente"]);
    expect(corta({ capas }, ["Caramelo"])).toEqual(["7 Decoración: Hilo de caramelo", "5 Protagonista: 20 ml Agua caliente"]);
  });

  it("the preparation of an option still prints", () => {
    expect(corta({ capas: [{ n: 3, capa: "Cuerpo", lineas: [], nota: "Mezclar un poco con el fondo · Canela: Espolvorear al final" }] })).toEqual(["3 Cuerpo: Canela: Espolvorear al final"]);
  });

  it("joins identical drinks and keeps different ones apart", () => {
    const b = (nombre: string, cliente?: string, cantidad = 1, modificadores: string[] = []) => ({ nombre, cantidad, modificadores, pasos: [], ...(cliente ? { cliente } : {}) });
    const j = juntarIguales([b("Tinto", "Juan"), b("Latte", "Luis"), b("Tinto", "Marta", 2), b("Latte", "Ana", 1, ["Deslactosada"])]);
    expect(j.map((x) => `${x.cantidad} ${x.nombre} ${x.cliente}`)).toEqual(["3 Tinto Juan, Marta ×2", "1 Latte Luis", "1 Latte Ana"]);
    expect(juntarIguales([b("Tinto", "Ana", 2)])[0]).toMatchObject({ cantidad: 2, cliente: "Ana" });
  });
});
