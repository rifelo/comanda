import { describe, expect, it } from "vitest";
import { esLimitePorNumero, inicioDiaBogota, ultimaSesion } from "./sesion";

const t = (hhmm: string, texto: string) => ({ at: new Date(`2026-11-15T${hhmm}:00-05:00`), texto });

describe("ultimaSesion", () => {
  it("drops what came before a silence of more than an hour", () => {
    const turnos = [t("21:41", "Hola"), t("21:59", "¿descuento?"), t("23:40", "Buenos días"), t("23:41", "un café")];
    expect(ultimaSesion(turnos).map((x) => x.texto)).toEqual(["Buenos días", "un café"]);
  });
  it("keeps a conversation with short pauses whole", () => {
    const turnos = [t("07:50", "Hola"), t("08:09", "¿Aún no?"), t("08:40", "Gracias")];
    expect(ultimaSesion(turnos)).toHaveLength(3);
  });
  it("handles empty history", () => {
    expect(ultimaSesion([])).toEqual([]);
  });
});

describe("esLimitePorNumero", () => {
  it("spots the per-number rate limit", () => {
    expect(esLimitePorNumero('WhatsApp 429: "Too many requests for one number"')).toBe(true);
    expect(esLimitePorNumero("WhatsApp 400: (#131056) Pair rate limit")).toBe(true);
    expect(esLimitePorNumero('WhatsApp 401: "Invalid api token."')).toBe(false);
  });
});

describe("inicioDiaBogota", () => {
  it("is 05:00 UTC of the Yopal day, also late at night", () => {
    expect(inicioDiaBogota(new Date("2026-11-24T18:40:00Z")).toISOString()).toBe("2026-11-24T05:00:00.000Z");
    expect(inicioDiaBogota(new Date("2026-11-25T01:10:00Z")).toISOString()).toBe("2026-11-24T05:00:00.000Z");
  });
});

describe("chatComoTexto", () => {
  it("dates each line in Yopal time and skips unreadable team messages", async () => {
    const { chatComoTexto } = await import("./sesion");
    const t = chatComoTexto([
      { autor: "cliente", texto: "Calle 10\n#5-20", at: new Date("2026-12-14T07:42:00-05:00") },
      { autor: "equipo", texto: "[mensaje del equipo]", at: new Date("2026-12-14T07:43:00-05:00") },
      { autor: "equipo", texto: "Listo", at: new Date("2026-12-14T07:43:00-05:00") },
    ]);
    expect(t.split("\n")).toHaveLength(2);
    expect(t).toMatch(/14 de dic.*7:42.*cliente: Calle 10 #5-20/);
    expect(t).toContain("café (persona del equipo): Listo");
  });
});

describe("limpiarCampo", () => {
  it("quita restos de JSON al final y valores vacíos", async () => {
    const { limpiarCampo } = await import("./sesion");
    expect(limpiarCampo("Entrega gratis en la droguería BARCO.”,")).toBe("Entrega gratis en la droguería BARCO.");
    expect(limpiarCampo("avisarle cuando salga.}")).toBe("avisarle cuando salga.");
    expect(limpiarCampo(" null ")).toBeNull();
  });
});
