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
