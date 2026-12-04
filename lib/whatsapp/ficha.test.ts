import { describe, expect, it } from "vitest";
import { enlazarClaves, entregaDeSiempre, habitosDePedidos, lugarDeOrden, nombreDeSiempre, pedidoDeSiempre, telefonoDe, usuario } from "./ficha";

const vacia = { wa_id: null, user_id: null, username: null };

describe("enlazarClaves", () => {
  it("links a file pre-loaded by @username to the phone that writes", () => {
    expect(enlazarClaves({ ...vacia, username: "bibizperez" }, { waId: "573223055222", userId: "RS.1", username: "BibizPerez" })).toEqual({
      wa_id: "573223055222",
      user_id: "RS.1",
    });
  });
  it("uses the BSUID as the key when there is no phone", () => {
    expect(enlazarClaves({ ...vacia, username: "ana" }, { waId: "RS.9", userId: "RS.9", username: "ana" })).toEqual({ wa_id: "RS.9", user_id: "RS.9" });
  });
  it("never replaces a known phone with a BSUID", () => {
    expect(enlazarClaves({ wa_id: "573001112233", user_id: "RS.9", username: "ana" }, { waId: "RS.9", userId: "RS.9", username: "ana" })).toEqual({});
  });
  it("upgrades a BSUID key to the phone once it shows up", () => {
    expect(enlazarClaves({ wa_id: "RS.9", user_id: "RS.9", username: "ana" }, { waId: "573001112233", userId: "RS.9", username: "ana" })).toEqual({
      wa_id: "573001112233",
    });
  });
  it("follows a changed @username", () => {
    expect(enlazarClaves({ wa_id: "573001112233", user_id: null, username: "ana" }, { waId: "573001112233", userId: null, username: "@ana.cafe" })).toEqual({
      username: "ana.cafe",
    });
  });
});

describe("telefonoDe / usuario", () => {
  it("prefers the phone that wrote, else the one on file", () => {
    expect(telefonoDe({ waId: "573001112233", userId: null, username: null }, null)).toBe("573001112233");
    expect(telefonoDe({ waId: "RS.9", userId: "RS.9", username: null }, { wa_id: "573001112233", user_id: "RS.9", username: null })).toBe("573001112233");
    expect(telefonoDe({ waId: "RS.9", userId: "RS.9", username: null }, { wa_id: "RS.9", user_id: "RS.9", username: null })).toBeNull();
  });
  it("normalises usernames", () => {
    expect(usuario("@BibizPerez ")).toBe("bibizperez");
    expect(usuario("")).toBeNull();
  });
});

describe("habitosDePedidos", () => {
  const grupos = { leche: { name: "Leche" }, tam: { name: "Tamaño" }, extra: { name: "Extras" } };
  it("lists options repeated in most orders", () => {
    const mods: Record<string, string | string[]>[] = [
      { leche: "Deslactosada", tam: "16 oz" },
      { leche: "Deslactosada", tam: "12 oz" },
      { leche: "Deslactosada", tam: "16 oz", extra: ["Vainilla"] },
      { leche: "Entera" },
    ];
    expect(habitosDePedidos(mods, grupos)).toEqual(["Leche: Deslactosada (3 de 4 veces)", "Tamaño: 16 oz (2 de 3 veces)"]);
  });
  it("counts options that change the price per product", () => {
    const g = { base: { name: "Base", options: [{ delta: 0 }, { delta: 1000 }] }, leche: { name: "Leche", options: [{ delta: 0 }] } };
    const j = (producto: string, base: string) => ({ producto, mods: { base, leche: "Deslactosada" } });
    expect(habitosDePedidos([j("Jugo de guanábana", "En leche"), j("Jugo de guanábana", "En leche"), j("Jugo de maracumango", "En agua"), j("Jugo de maracumango", "En agua")], g)).toEqual([
      "Jugo de guanábana · Base: En leche (2 de 2 veces)",
      "Jugo de maracumango · Base: En agua (2 de 2 veces)",
      "Leche: Deslactosada (4 de 4 veces)",
    ]);
  });
  it("ignores one-offs, unknown groups and empty picks", () => {
    expect(habitosDePedidos([{ extra: ["Vainilla"] }, { otro: "x" }, { tam: "" }], grupos)).toEqual([]);
  });
});

describe("pedidoDeSiempre", () => {
  const maracu = ["Jugo de maracumango", "Jugo de maracumango"];
  it("is what really repeats in the last 6 orders, not an old one", () => {
    expect(pedidoDeSiempre([maracu, maracu, ["Tinto"], maracu, ["Cappuccino"], ["Americano"], ["Tinto"], ["Cappuccino"]])).toBe("Jugo de maracumango (3 de sus últimos 6 pedidos)");
  });
  it("needs three orders: cups of one order and the packaging line don't count", () => {
    expect(pedidoDeSiempre([["Pony Malta"]])).toBeNull();
    expect(pedidoDeSiempre([maracu, maracu])).toBeNull();
    expect(pedidoDeSiempre([["Empaque domicilio"], ["Empaque domicilio"], ["Empaque domicilio"]])).toBeNull();
    expect(pedidoDeSiempre([])).toBeNull();
  });
});

describe("entregaDeSiempre", () => {
  const cerca = (d: string, n = "Aleja") => ({ order_type: "llevar", se_lo_llevamos: true, delivery_address: d, customer_name: n });
  const recoge = { order_type: "llevar", se_lo_llevamos: false, delivery_address: null, customer_name: "Aleja" };
  const dom = { order_type: "domicilio", delivery_address: "Cra 20 #10-05", telefono_recibe: "3000000000", customer_name: "Ana" };
  it("remembers the nearby point even when nobody saved it", () => {
    expect(entregaDeSiempre([cerca("La droguería BARCO"), cerca("Droguería Barco"), cerca("La droguería BARCO")], null)).toBe("La droguería BARCO, punto cercano (3 de sus últimos 3 pedidos)");
  });
  it("keeps the usual place after a one-off somewhere else", () => {
    expect(entregaDeSiempre([recoge, cerca("La droguería BARCO"), cerca("La droguería BARCO")], null)).toContain("La droguería BARCO");
  });
  it("offers the latest place when nothing repeats", () => {
    expect(entregaDeSiempre([dom], null)).toBe("domicilio a Cra 20 #10-05, recibe Ana, teléfono 3000000000 (la última vez)");
    expect(entregaDeSiempre([recoge, dom], null)).toBe("recoge en el café (la última vez)");
  });
  it("adds what the customer told us only if it is a different place", () => {
    expect(entregaDeSiempre([cerca("Droguería BARCO")], "Droguería BARCO (entrega cercana)")).not.toContain("anotado");
    expect(entregaDeSiempre([recoge], "portería")).toContain("también tenemos anotado: portería");
    expect(entregaDeSiempre([], "portería")).toBe("portería");
    expect(entregaDeSiempre([], null)).toBeNull();
  });
  it("ignores orders taken in the café", () => {
    expect(lugarDeOrden({ order_type: "aqui", delivery_address: null })).toBeNull();
  });
});

describe("nombreDeSiempre", () => {
  const o = (n: string | null) => ({ order_type: "llevar", delivery_address: null, customer_name: n });
  it("takes the most repeated name, not a one-off for someone else", () => {
    expect(nombreDeSiempre([o("Leni"), o("Aleja"), o("aleja")])).toBe("Aleja");
    expect(nombreDeSiempre([o("Clientes de WhatsApp"), o(null)])).toBeNull();
  });
});
