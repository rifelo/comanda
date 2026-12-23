import { describe, expect, it } from "vitest";
import { breakDrinkName, capitalizeWords, cupDrinkLines, cupDrinkName, cupScanHead, cutPoint, drinkKicker, instagramLink, layoutName, navidad, orderNumber, rosterLine } from "./label";

describe("drinkKicker", () => {
  it("names the person, uppercased, with the brand's Pa'", () => {
    expect(drinkKicker("Juan", "Cafe PA'YO")).toBe("PA' JUAN");
    expect(drinkKicker("  juan   carlos ", "x")).toBe("PA' JUAN CARLOS");
    expect(drinkKicker("María", "x")).toBe("PA' MARÍA");
  });
  it("falls back to the brand when there is no person", () => {
    expect(drinkKicker(undefined, "Cafe PA'YO")).toBe("CAFE PA'YO");
    expect(drinkKicker("   ", "Cafe PA'YO")).toBe("CAFE PA'YO");
    expect(drinkKicker(null, null)).toBe("");
  });
});

describe("rosterLine", () => {
  const upTo = (n: number) => (s: string) => s.length <= n;
  it("joins the names when they fit", () => {
    expect(rosterLine(["Juan", "María"], upTo(40))).toBe("Juan · María");
  });
  it("drops names from the end and counts the rest", () => {
    expect(rosterLine(["Juan", "María", "Pedro", "Camila"], upTo(20))).toBe("Juan · María +2");
    expect(rosterLine(["Juan", "María", "Pedro"], upTo(9))).toBe("Juan +2");
  });
  it("gives up to a count when not even one name fits", () => {
    expect(rosterLine(["Maximiliano"], upTo(5))).toBe("1 personas");
    expect(rosterLine([], upTo(40))).toBe("");
    expect(rosterLine(["  ", "Ana "], upTo(40))).toBe("Ana");
  });
});

describe("orderNumber", () => {
  it("strips the series prefix from a folio", () => {
    expect(orderNumber("A-247")).toBe("247");
    expect(orderNumber("A-1")).toBe("1");
    expect(orderNumber(" B-12 ")).toBe("12");
  });
  it("leaves folios without a prefix alone", () => {
    expect(orderNumber("PRUEBA")).toBe("PRUEBA");
    expect(orderNumber("31")).toBe("31");
  });
});

describe("instagramLink", () => {
  it("normalises the handle and builds the profile URL", () => {
    expect(instagramLink("cafepayo")).toEqual({ handle: "cafepayo", url: "https://www.instagram.com/cafepayo" });
    expect(instagramLink(" @CafePayo/ ")).toEqual({ handle: "cafepayo", url: "https://www.instagram.com/cafepayo" });
  });
});

describe("breakDrinkName", () => {
  // 10 px per character, so a 60 px line holds six.
  const width = (t: string) => t.length * 10;

  it("keeps a name that fits on one line", () => {
    expect(breakDrinkName("X-PRESSO", 2, 100, width)).toEqual(["X-PRESSO"]);
  });
  it("uppercases and opens the next line with an apostrophe when it breaks between words", () => {
    expect(breakDrinkName("Latte frío", 2, 60, width)).toEqual(["LATTE", "'FRÍO"]);
  });
  it("closes the line with an apostrophe when it has to cut a word", () => {
    expect(breakDrinkName("Americano", 2, 60, width)).toEqual(["AMERI'", "CANO"]);
  });
  it("uses the third line only when asked for it", () => {
    expect(breakDrinkName("Aromática de panela", 2, 70, width)).toBeNull();
    expect(breakDrinkName("Aromática de panela", 3, 70, width)).toEqual(["AROMÁT'", "ICA DE", "'PANELA"]);
  });
  it("gives up when the name cannot fit in the lines allowed", () => {
    expect(breakDrinkName("Americano", 1, 60, width)).toBeNull();
    expect(breakDrinkName("   ", 2, 60, width)).toBeNull();
  });
});

describe("capitalizeWords", () => {
  it("capitalizes each word like the canvas's text-transform", () => {
    expect(capitalizeWords("maría  alejandra ")).toBe("María Alejandra");
    expect(capitalizeWords("latte de avena")).toBe("Latte De Avena");
    expect(capitalizeWords("")).toBe("");
  });
});

describe("layoutName", () => {
  // every character is 0.6 em wide
  const measure = (t: string, px: number) => t.length * px * 0.6;
  it("keeps a short name on one line at full size", () => {
    expect(layoutName("Ana", measure, 560)).toEqual({ size: 110, lines: ["Ana"] });
  });
  it("breaks «Doc. Bibiana» in two when that prints bigger", () => {
    expect(layoutName("Doc. Bibiana", measure, 560)).toEqual({ size: 92, lines: ["Doc.", "Bibiana"] });
  });
  it("picks the most balanced break", () => {
    expect(layoutName("Ana María López", measure, 560).lines).toEqual(["Ana María", "López"]);
  });
  it("keeps one word on one line, shrinking it", () => {
    const r = layoutName("Maximiliano", measure, 560);
    expect(r.lines).toEqual(["Maximiliano"]);
    expect(r.size).toBeLessThan(110);
  });
});

describe("navidad", () => {
  it("runs from 1 November to 6 January", () => {
    expect(navidad(new Date(2026, 9, 31))).toBe(false);
    expect(navidad(new Date(2026, 10, 1))).toBe(true);
    expect(navidad(new Date(2026, 11, 24))).toBe(true);
    expect(navidad(new Date(2027, 0, 6))).toBe(true);
    expect(navidad(new Date(2027, 0, 7))).toBe(false);
  });
});

describe("cupDrinkName", () => {
  it("lowercases and tidies the spaces", () => {
    expect(cupDrinkName("Latte  frío")).toBe("latte frío");
  });
});

describe("cutPoint", () => {
  it("cuts between syllables, closest to the middle", () => {
    const cut = (w: string) => { const c = cutPoint(w); return c == null ? null : `${w.slice(0, c)}|${w.slice(c)}`; };
    expect(cut("cappuccino")).toBe("cappuc|cino");
    expect(cut("guanábana")).toBe("guaná|bana");
    expect(cut("maracumango")).toBe("maracu|mango");
    expect(cut("americano")).toBe("ameri|cano");
    expect(cut("granizado")).toBe("grani|zado");
  });
  it("keeps ch, ll, rr, qu and consonant + l/r together", () => {
    expect(cutPoint("vainilla")).toBe(3); // vai|nilla, never vainil|la
    expect(cutPoint("brownie")).not.toBe(1);
  });
  it("gives up on short words", () => {
    expect(cutPoint("latte")).toBeNull();
  });
});

describe("cupDrinkLines", () => {
  const measure = (s: string) => s.length * 10;
  it("wraps whole words when not splitting", () => {
    expect(cupDrinkLines("jugo de maracumango", 80, measure, false)).toEqual(["jugo de", "maracumango"]);
  });
  it("cuts a word wider than the column with the brand's apostrophe", () => {
    expect(cupDrinkLines("jugo de maracumango", 80, measure, true)).toEqual(["jugo de", "maracu'", "mango"]);
  });
  it("glues the halves back when they fit on one line", () => {
    expect(cupDrinkLines("cappuccino", 100, (s) => (s === "cappuccino" ? 110 : s.length * 9), true)).toEqual(["cappuc'cino"]);
  });
});

describe("cupScanHead", () => {
  it("says the points the cup adds", () => {
    expect(cupScanHead(9)).toBe("+9 puntos");
    expect(cupScanHead(1)).toBe("+1 punto");
  });
  it("falls back to the call to scan when the points are unknown", () => {
    expect(cupScanHead(0)).toBe("Escanéame");
    expect(cupScanHead(undefined)).toBe("Escanéame");
  });
});
