import { describe, expect, it } from "vitest";
import { agruparPorProveedor, codigoEnMensaje, codigoPedido, diasLegibles, diasParaPedir, fechaMas, mensajePedido, porPedir, siglaProveedor, tocaHoy, waLink, type PedirItem } from "./compras";

const item = (over: Partial<PedirItem> & { id: string; name: string }): PedirItem => ({
  unit: "und", stock: 100, stock_critico: 0, stock_min: 0, stock_objetivo: null, pack_qty: null, pack_label: null, pieza_qty: null, proveedor_id: null, ...over,
});
const leche = item({ id: "leche", name: "Leche", unit: "ml", stock: 1800, stock_critico: 900, stock_min: 2700, stock_objetivo: 10800, pack_qty: 5400, pieza_qty: 900, pack_label: "bolsa", proveedor_id: "p1" });
const vasos = item({ id: "vasos", name: "Vasos", stock: 400, stock_min: 100, pack_qty: 50, proveedor_id: "p2" });
const cafe = item({ id: "cafe", name: "Café", unit: "g", stock: 0, stock_min: 500, stock_objetivo: 2500, proveedor_id: "p1" });
const vacio = { faltantes: [], solicitudes: [], enCamino: {} };

describe("porPedir", () => {
  it("lists what is under its reorder point, in whole lots, red first", () => {
    const l = porPedir({ items: [leche, vasos, cafe], ...vacio });
    expect(l.map((x) => x.key)).toEqual(["cafe", "leche"]);
    expect(l[0]).toMatchObject({ nivel: "rojo", qty: 2500, motivos: ["nivel"] });
    expect(l[1]).toMatchObject({ nivel: "amarillo", qty: 10800, legible: "12 bolsas" });
  });
  it("adds what the team flagged or asked for, even when the level is fine", () => {
    const l = porPedir({
      items: [vasos],
      faltantes: [{ id: "f1", ingrediente_id: "vasos", estado: "bajo", note: "quedan pocos" }],
      solicitudes: [{ id: "s1", ingrediente_id: "vasos", nombre: null, qty: 120, note: null, requested_by_name: "Pipe", requested_at: "" }],
      enCamino: {},
    });
    expect(l[0]).toMatchObject({ qty: 150, motivos: ["faltante", "solicitud"], solicitudIds: ["s1"], faltanteIds: ["f1"], notas: ["quedan pocos"] });
  });
  it("one lot when nothing says how much; free text goes as its own line", () => {
    const l = porPedir({
      items: [vasos],
      faltantes: [{ id: "f1", ingrediente_id: "vasos", estado: "agotado", note: null }],
      solicitudes: [{ id: "s2", ingrediente_id: null, nombre: "Jabón de loza", qty: null, note: "el grande", requested_by_name: null, requested_at: "" }],
      enCamino: {},
    });
    expect(l.find((x) => x.key === "vasos")!.qty).toBe(50);
    expect(l.find((x) => x.key === "s2")).toMatchObject({ ingredienteId: null, nombre: "Jabón de loza", qty: 1, legible: null });
  });
  it("skips what is already on its way unless someone asked again", () => {
    expect(porPedir({ items: [cafe], ...vacio, enCamino: { cafe: 2500 } })).toEqual([]);
    const again = porPedir({ items: [cafe], faltantes: [], solicitudes: [{ id: "s", ingrediente_id: "cafe", nombre: null, qty: null, note: null, requested_by_name: null, requested_at: "" }], enCamino: { cafe: 2500 } });
    expect(again).toHaveLength(1);
  });
});

describe("order days", () => {
  it("tocaHoy / diasParaPedir / diasLegibles", () => {
    expect(tocaHoy([0, 3], 3)).toBe(true);
    expect(tocaHoy([0, 3], 4)).toBe(false);
    expect(tocaHoy([], 4)).toBe(true);
    expect(diasParaPedir([0, 3], 4)).toBe(3);
    expect(diasParaPedir([0, 3], 3)).toBe(0);
    expect(diasParaPedir([], 3)).toBeNull();
    expect(diasLegibles([3, 0])).toBe("lun · jue");
    expect(diasLegibles([])).toBe("cualquier día");
  });
  it("groups by supplier: due today first, no supplier last", () => {
    const lineas = porPedir({ items: [leche, cafe, item({ id: "x", name: "Sin dueño", stock: 0, stock_min: 5 }), item({ id: "v", name: "Vasos", stock: 0, stock_min: 5, proveedor_id: "p2" })], ...vacio });
    const g = agruparPorProveedor(lineas, [
      { id: "p1", name: "Lácteos", whatsapp: null, dias_pedido_idx: [3], entrega_dias: 1 },
      { id: "p2", name: "Plásticos", whatsapp: "573001112233", dias_pedido_idx: [0], entrega_dias: 2 },
    ], 0);
    expect(g.map((x) => x.proveedor?.name ?? null)).toEqual(["Plásticos", "Lácteos", null]);
    expect(g[0]).toMatchObject({ toca: true, faltan: 0 });
    expect(g[1]).toMatchObject({ toca: false, faltan: 3 });
    expect(g[1].lineas.map((l) => l.key)).toEqual(["cafe", "leche"]);
  });
});

describe("mensajePedido / waLink / fechaMas", () => {
  it("writes the order and the link", () => {
    const t = mensajePedido({ negocio: "Café Pa' Yo", codigo: "261222-LGV", direccion: "Carrera 14 #33B - 04, Yopal, Casanare", recibe: null, lineas: [{ nombre: "Leche entera", cantidad: "11 bolsas" }, { nombre: "Leche deslactosada", cantidad: "6 bolsas" }], nota: "para mañana" });
    expect(t).toBe([
      "*PEDIDO CAFÉ PA' YO · N.º 261222-LGV*",
      "*Dirección:* Carrera 14 #33B - 04, Yopal, Casanare",
      "*Productos*\n1. Leche entera — *11 bolsas*\n2. Leche deslactosada — *6 bolsas*",
      "para mañana",
      "Por favor confírmenos disponibilidad, valor total y hora de entrega.\n¡Gracias!",
    ].join("\n\n"));
    expect(codigoEnMensaje(t)).toBe("261222-LGV");
    expect(waLink("57 300 111 2233", "hola ¿qué?")).toBe("https://wa.me/573001112233?text=hola%20%C2%BFqu%C3%A9%3F");
    expect(waLink(null, "x")).toBeNull();
  });
  it("codes the order by day and supplier", () => {
    expect(siglaProveedor("Leche Gran Vía")).toBe("LGV");
    expect(siglaProveedor("Café Okana")).toBe("COK");
    expect(siglaProveedor("Cioro")).toBe("CIO");
    expect(siglaProveedor("La Casa del Panadero")).toBe("CPA");
    expect(siglaProveedor("Alimtec SAS")).toBe("ALI");
    expect(siglaProveedor(null)).toBe("PED");
    expect(codigoPedido("2026-12-22", "Leche Gran Vía")).toBe("261222-LGV");
    expect(codigoPedido("2026-12-22", "Leche Gran Vía", 2)).toBe("261222-LGV-2");
    expect(codigoEnMensaje("*PEDIDO CAFÉ PA' YO · N.º 261222-LGV-2*\n...")).toBe("261222-LGV-2");
    expect(codigoEnMensaje("Hola, ¿cómo vas?")).toBeNull();
  });
  it("adds calendar days", () => {
    expect(fechaMas("2026-10-30", 2)).toBe("2026-11-01");
  });
});
