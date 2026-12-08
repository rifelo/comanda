import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { TurnoContext } from "@/lib/turno/server";
import { contextoPayo, ejecutar, marcaHecho, reglasPayo, TOOLS } from "./agente";

/**
 * Payo as a Claude Console agent («PA'YO · Turnos», Managed Agents). The
 * agent — model, fixed rules, tools — lives in the Console, versioned
 * (scripts/agente-turnos syncs it). Each Payo conversation is one session:
 * it keeps its own history, so we only send the new question. The day's
 * context (turnos, team, who asks, approved lessons) goes in as a system
 * message; the tools run here with the person's context.
 *
 * Env: PAYO_AGENT_ID, PAYO_AGENT_ENV_ID. Without them (or on any error before
 * text streams) app/api/payo falls back to the in-app loop (responderPayo).
 */
export const NOMBRE_AGENTE = "PA'YO · Turnos";
export const MODELO_AGENTE = "claude-opus-5-5";
/** A session older than this starts over (the date/time context would be stale). */
export const SESION_MAX_MS = 60 * 60 * 1000;
const LIMITE_MS = 110_000;

export const consolaActiva = () => !!process.env.PAYO_AGENT_ID && !!process.env.PAYO_AGENT_ENV_ID;

/** System prompt of the Console agent: the fixed rules plus how context arrives. */
export function sistemaAgente(sede: string): string {
  return `${reglasPayo(sede)}

# Cómo te llega el contexto
Con cada pregunta recibes un mensaje de sistema con la fecha y hora en Yopal, quién te escribe, los turnos de la sede con su turno_id, el equipo y lo que hemos aprendido (lecciones aprobadas por el dueño). Síguelo; nunca lo menciones.`;
}

export function herramientasAgente() {
  return TOOLS.map((t) => ({
    type: "custom" as const,
    name: t.name,
    description: t.description ?? "",
    input_schema: t.input_schema as { type: "object"; properties?: Record<string, unknown>; required?: string[] },
  }));
}

const texto = (t: string) => ({ type: "text" as const, text: t });

/**
 * Streams the agent's reply. `sesion` is the conversation's session (null =
 * create one); `alSesion` gets the id to store, `alVersion` the prompt version.
 */
export async function* responderConsola(
  ctx: TurnoContext,
  sesion: string | null,
  pregunta: string,
  titulo: string,
  alSesion: (id: string) => void,
  alVersion: (v: string) => void,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const agentId = process.env.PAYO_AGENT_ID;
  const envId = process.env.PAYO_AGENT_ENV_ID;
  if (!agentId || !envId) throw new Error("Faltan PAYO_AGENT_ID / PAYO_AGENT_ENV_ID.");
  const client = new Anthropic();
  const sesionId = sesion ?? (await client.beta.sessions.create({ agent: agentId, environment_id: envId, title: titulo.slice(0, 80) })).id;
  alSesion(sesionId);

  const c = await contextoPayo(ctx);
  alVersion(c.version);
  const abort = new AbortController();
  const reloj = setTimeout(() => abort.abort(), LIMITE_MS);
  const cortar = () => abort.abort();
  signal?.addEventListener("abort", cortar);
  let escribio = false;
  const hechos: string[] = [];
  try {
    // Stream first, then send: events before the stream opens would arrive late.
    const stream = await client.beta.sessions.events.stream(sesionId, {}, { signal: abort.signal });
    await client.beta.sessions.events.send(sesionId, {
      // The system message goes last; it applies to this turn and the next ones.
      events: [
        { type: "user.message" as const, content: [texto(pregunta)] },
        { type: "system.message" as const, content: [texto(`${c.persona}\n\n${c.lecciones}${c.fijo}`)] },
      ],
    });
    for await (const ev of stream) {
      if (ev.type === "agent.message") {
        for (const b of ev.content) {
          if (b.type === "text" && b.text.trim()) {
            if (escribio) yield "\n\n";
            escribio = true;
            yield b.text.trim();
          }
        }
      } else if (ev.type === "agent.custom_tool_use") {
        const r = await ejecutar(ctx, ev.name, ev.input);
        const h = marcaHecho(ev.name, r);
        if (h) hechos.push(h);
        await client.beta.sessions.events.send(sesionId, {
          events: [{ type: "user.custom_tool_result", custom_tool_use_id: ev.id, content: [texto(r.content)], is_error: r.is_error ?? false }],
        });
      } else if (ev.type === "session.status_idle") {
        if (ev.stop_reason.type !== "requires_action") break;
      } else if (ev.type === "session.status_terminated") {
        break;
      } else if (ev.type === "session.error") {
        console.error("[payo consola] session.error:", JSON.stringify(ev).slice(0, 500));
      }
    }
    if (hechos.length) yield `\n\n${hechos.join("\n")}`;
  } finally {
    clearTimeout(reloj);
    signal?.removeEventListener("abort", cortar);
  }
}
