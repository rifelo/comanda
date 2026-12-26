import { describe, expect, it } from "vitest";
import { cambiosComanda, type VersionComanda } from "./cambios";
import { renderTicketHtml, TicketDocSchema, type TicketLine } from "./ticket";

const tinto: TicketLine = { sku: "BC-001", name: "Tinto", qty: 1, mods: [] };
const latte: TicketLine = { sku: "BF-005", name: "Latte frío", qty: 1, mods: ["Leche: Entera"] };
const torta: TicketLine = { sku: "PO-001", name: "Torta", qty: 1, mods: [] };
const hay = (ls: TicketLine[]) => ls.some((l) => l.sku?.startsWith("B"));
const v = (lines: TicketLine[], rest: Partial<VersionComanda> = {}): VersionComanda => ({ lines, orderType: "aqui", ...rest });
const dif = (a: VersionComanda, b: VersionComanda) => cambiosComanda(a, b, hay);

describe("cambiosComanda", () => {
  it("says nothing when the bar has nothing new", () => {
    expect(dif(v([tinto, latte]), v([latte, tinto]))).toEqual([]);
    expect(dif(v([tinto]), v([{ ...tinto, customer: "Juan" }]))).toEqual([]);
    expect(dif(v([{ ...tinto, qty: 2 }]), v([tinto, tinto]))).toEqual([]);
  });
  it("lists added drinks first, then removed ones", () => {
    expect(dif(v([tinto]), v([latte]))).toEqual(["+ 1× Latte frío · Leche: Entera", "− 1× Tinto"]);
    expect(dif(v([tinto]), v([{ ...tinto, qty: 3 }]))).toEqual(["+ 2× Tinto"]);
  });
  it("shows an option change as one out, one in", () => {
    expect(dif(v([latte]), v([{ ...latte, mods: ["Leche: Deslactosada"] }]))).toEqual(["+ 1× Latte frío · Leche: Deslactosada", "− 1× Latte frío · Leche: Entera"]);
  });
  it("skips changes only in food, but tells the bar when the last drink goes", () => {
    expect(dif(v([tinto]), v([tinto, torta]))).toEqual([]);
    expect(dif(v([tinto, torta]), v([torta]))).toEqual(["− 1× Tinto"]);
  });
  it("covers type, gluten and note on orders with drinks only", () => {
    expect(dif(v([tinto]), v([tinto], { orderType: "llevar", sinGluten: true, note: "sin azúcar" }))).toEqual(["Ahora es PARA LLEVAR", "Ahora es SIN GLUTEN", "Cambió la nota"]);
    expect(dif(v([torta]), v([torta], { orderType: "llevar" }))).toEqual([]);
    expect(dif(v([tinto], { note: " x " }), v([tinto], { note: "x" }))).toEqual([]);
  });
  it("prints them on the comanda, which survives the relay", () => {
    const doc = TicketDocSchema.parse({ kind: "comanda", folio: "A-12", at: "2026-12-26T15:00:00Z", orgName: "P", lines: [latte], cambios: ["+ 1× Latte frío", "− 1× Tinto <b>"] });
    const html = renderTicketHtml(doc);
    expect(html).toContain("Cambió el pedido");
    expect(html).toContain("− 1× Tinto &lt;b&gt;");
    expect(renderTicketHtml({ ...doc, cambios: undefined })).not.toContain("Cambió el pedido");
  });
});
