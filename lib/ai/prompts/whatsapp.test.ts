import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { generar, leerPrompts } from "../../../scripts/agente-prompts.mjs";
import { readFileSync } from "node:fs";
import { BASE, GLOSARIO, PLAYBOOKS } from "./whatsapp.generated";
import { instrucciones, reglasAgente } from "@/lib/ai/whatsapp-agent";

describe("prompts del agente de WhatsApp", () => {
  it("el archivo generado está al día con los .md (corre node scripts/agente-prompts.mjs)", () => {
    expect(readFileSync("lib/ai/prompts/whatsapp.generated.ts", "utf8")).toBe(generar(leerPrompts()));
  });

  it("el prompt armado trae base, glosario y todos los playbooks, sin marcadores sueltos", () => {
    const r = reglasAgente("PA'YO");
    expect(r).not.toMatch(/\{\{/);
    expect(r).toContain("Atiendes el WhatsApp de PA'YO");
    expect(r).toContain("# Glosario");
    for (const p of PLAYBOOKS) expect(r).toContain(`## ${p.titulo}`);
    expect(r).toContain("Soy Payo, el asistente virtual de PA'YO");
    expect(BASE.length).toBeGreaterThan(500);
    expect(GLOSARIO).toContain("Meno");
  });

  it("cada playbook dice cuándo aplica y qué hacer", () => {
    for (const p of PLAYBOOKS) {
      expect(p.texto, p.archivo).toContain("**Cuándo aplica:**");
      expect(p.texto, p.archivo).toContain("**Qué hacer**");
    }
  });

  it("no crece sin que nadie lo note (caché y costo)", () => {
    const local = { nombre: "PA'YO", direccion: null, horario: null, domicilios: null, instagram: null, pagos: null };
    expect(instrucciones(local, "(menú)").length).toBeLessThan(45_000);
  });
});
