import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown";
import { codigosCitados, tituloDe } from "./tipos";

describe("parseMarkdown", () => {
  it("splits paragraphs and lists", () => {
    const b = parseMarkdown("Haz esto:\n\n1. Mide **100 g**\n2. Bate\n\n- uno\n- dos\n\nListo [PP-05]");
    expect(b.map((x) => x.t)).toEqual(["p", "ol", "ul", "p"]);
    expect(b[1]).toMatchObject({ t: "ol", start: 1, items: [[{ t: "text", v: "Mide " }, { t: "b", v: "100 g" }], [{ t: "text", v: "Bate" }]] });
    expect(b[3]).toMatchObject({ t: "p", inl: [{ t: "text", v: "Listo " }, { t: "cita", v: "PP-05" }] });
  });

  it("keeps numbering when the list starts later", () => {
    expect(parseMarkdown("3. tres\n4. cuatro")[0]).toMatchObject({ t: "ol", start: 3 });
  });

  it("never turns text into markup", () => {
    expect(parseInline("<b>hola</b> *ojo*")).toEqual([{ t: "text", v: "<b>hola</b> " }, { t: "i", v: "ojo" }]);
  });
});

describe("helpers", () => {
  it("lists cited codes once, in order", () => {
    expect(codigosCitados("Ver [PP-05] y AC-02, otra vez PP-05")).toEqual(["PP-05", "AC-02"]);
  });
  it("titles a chat from its first question", () => {
    expect(tituloDe("¿cómo preparo el cold foam?")).toBe("Cómo preparo el cold foam");
    expect(tituloDe("   ")).toBe("Nueva conversación");
  });
});
