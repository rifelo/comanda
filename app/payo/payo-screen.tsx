"use client";

import * as React from "react";
import { ArrowUp, CalendarDays, Check, HandHelping, Menu, MessageCircle, Plus, Square, Trash2, UserRoundCheck, Users, X } from "lucide-react";
import { toast } from "@/components/ui";
import { cn } from "@/lib/utils";
import { parseMarkdown } from "@/lib/asistente/markdown";
import type { ConversacionResumen, MensajeChat } from "@/lib/asistente/tipos";
import { borrarConversacion, cargarConversacion } from "@/app/turno/ayuda/actions";
import { BloqueVista } from "@/app/turno/ayuda/ayuda-screen";
import { cancelarSolicitud, conversacionesPayo, cubrirTurno, refrescarPanel } from "./actions";
import type { FilaTurno, PanelPayo, TarjetaSolicitud } from "./panel";

// Café Pa' Yo design system (same as «Hoy», /turno/chat).
const CREMA = "#f9f7e8";
const PAPEL = "#fffdf2";
const CAFE = "#502b1c";
const AMARILLO = "#f1a900";
const DISPLAY: React.CSSProperties = { fontFamily: "var(--pym-display), 'Arial Black', sans-serif" };
const pill = "inline-flex items-center gap-1.5 shrink-0 rounded-full border-2 border-[#502b1c] px-3 min-h-10 text-[13px] font-bold text-[#502b1c] disabled:opacity-40";

export function PayoScreen({
  nombre,
  nombreCompleto,
  sede,
  panel: panelInicial,
  conversaciones: iniciales,
  inicial,
}: {
  nombre: string;
  nombreCompleto: string;
  sede: string;
  panel: PanelPayo;
  conversaciones: ConversacionResumen[];
  inicial: { id: string | null; mensajes: MensajeChat[] };
}) {
  const [panel, setPanel] = React.useState(panelInicial);
  const [convs, setConvs] = React.useState(iniciales);
  const [actual, setActual] = React.useState<string | null>(inicial.id);
  const [mensajes, setMensajes] = React.useState<MensajeChat[]>(inicial.mensajes);
  const [texto, setTexto] = React.useState("");
  const [enviando, setEnviando] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  const [ocupado, setOcupado] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const finRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  const marcarUrl = (id: string | null) => window.history.replaceState(null, "", id ? `${window.location.pathname}?c=${id}` : window.location.pathname);

  const recargar = React.useCallback(() => {
    void refrescarPanel()
      .then(setPanel)
      .catch(() => {});
  }, []);

  // Requests show up for everyone: refresh every 30 s and when the app comes back.
  React.useEffect(() => {
    const t = setInterval(recargar, 30_000);
    const vis = () => document.visibilityState === "visible" && recargar();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [recargar]);

  React.useEffect(() => {
    if (mensajes.length) finRef.current?.scrollIntoView({ block: "end" });
  }, [mensajes]);

  React.useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [texto]);

  function nuevoChat() {
    abortRef.current?.abort();
    setActual(null);
    setMensajes([]);
    setTexto("");
    setMenu(false);
    marcarUrl(null);
    recargar();
  }

  async function abrir(id: string) {
    setMenu(false);
    if (id === actual) return;
    abortRef.current?.abort();
    setActual(id);
    setMensajes([]);
    marcarUrl(id);
    setMensajes(await cargarConversacion(id));
  }

  async function borrar(id: string) {
    if (!window.confirm("¿Borrar esta conversación?")) return;
    const res = await borrarConversacion(id);
    if (!res.ok) return toast("No se pudo borrar", "late");
    setConvs((cs) => cs.filter((c) => c.id !== id));
    if (id === actual) nuevoChat();
  }

  async function enviar(pregunta: string) {
    const q = pregunta.trim();
    if (!q || enviando) return;
    setTexto("");
    setEnviando(true);
    const tempUser: MensajeChat = { id: `u-${Date.now()}`, rol: "user", contenido: q, util: null };
    const tempBot: MensajeChat = { id: `a-${Date.now()}`, rol: "assistant", contenido: "", util: null };
    setMensajes((m) => [...m, tempUser, tempBot]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let convId = actual;
    try {
      const res = await fetch("/api/payo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversacionId: actual, pregunta: q }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? "No pude responder ahora.");
      }
      convId = res.headers.get("x-conversacion-id");
      if (convId && convId !== actual) {
        setActual(convId);
        marcarUrl(convId);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let acc = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        const t = acc;
        setMensajes((m) => m.map((x) => (x.id === tempBot.id ? { ...x, contenido: t } : x)));
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        const msg = (e as Error).message || "Sin conexión.";
        setMensajes((m) => m.map((x) => (x.id === tempBot.id ? { ...x, contenido: x.contenido || `${msg} Intenta otra vez.` } : x)));
      }
    } finally {
      setEnviando(false);
      abortRef.current = null;
      recargar();
      if (convId) {
        const [ms, cs] = await Promise.all([cargarConversacion(convId), conversacionesPayo()]).catch(() => [null, null] as const);
        if (ms && ms.length) setMensajes((cur) => (cur.some((x) => x.id === tempBot.id) ? ms : cur));
        if (cs) setConvs(cs);
      }
    }
  }

  async function cubrir(s: TarjetaSolicitud) {
    if (!window.confirm(`¿Cubres el turno ${s.turno} de ${s.solicitante}, ${s.dia.toLowerCase()} ${s.horario}? Queda a tu nombre de una vez.`)) return;
    setOcupado(s.id);
    const r = await cubrirTurno(s.id).catch(() => ({ ok: false, error: "Sin conexión." }));
    setOcupado(null);
    if (r.ok) toast("¡Listo! El turno quedó a tu nombre.", "ok");
    else toast(r.error ?? "No se pudo", "late");
    recargar();
  }

  async function cancelar(s: TarjetaSolicitud) {
    if (!window.confirm("¿Cancelar la solicitud? El turno sigue a tu nombre.")) return;
    setOcupado(s.id);
    const r = await cancelarSolicitud(s.id).catch(() => ({ ok: false, error: "Sin conexión." }));
    setOcupado(null);
    if (!r.ok) toast(r.error ?? "No se pudo", "late");
    recargar();
  }

  const abiertas = panel.solicitudes.filter((s) => s.estado === "abierta");
  const resueltas = panel.solicitudes.filter((s) => s.estado === "aceptada");
  const mios = panel.semana.filter((f) => f.mio && !f.pasado);
  const tituloChat = actual ? convs.find((c) => c.id === actual)?.titulo : null;

  return (
    <div className="flex flex-col h-dvh overflow-hidden" style={{ background: CREMA, color: CAFE, fontFamily: "var(--pym-body), system-ui, sans-serif" }}>
      <header className="shrink-0 flex items-center gap-2.5 px-4 pt-3.5 pb-2.5 max-w-2xl w-full mx-auto">
        <button type="button" onClick={() => setMenu(true)} aria-label="Abrir menú" className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]">
          <Menu size={20} strokeWidth={2.4} />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/icon.svg" alt="Café Pa' Yo" width={40} height={40} className="size-10 shrink-0 rounded-[10px]" />
        <div className="flex-1 min-w-0">
          <p className="m-0 font-slab text-[15px] leading-[18px] truncate">{tituloChat ?? "Payo"}</p>
          <p className="m-0 text-xs leading-4 text-[#606060] truncate">Turnos · {sede}</p>
        </div>
        <button type="button" onClick={nuevoChat} aria-label="Inicio" className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]" style={{ background: AMARILLO }}>
          <Plus size={20} strokeWidth={2.4} />
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-4 pt-1.5 pb-6 flex flex-col gap-3">
          {!actual ? (
            <>
              <h1 className="m-0 mt-1 uppercase text-[34px] leading-[32px] font-normal" style={DISPLAY}>
                {panel.saludo}
                {nombre ? `, ${nombre}` : ""}
              </h1>
              <p className="m-0 text-[15px] leading-[21px] font-light">
                {mios.length ? (
                  <>
                    Tu próximo turno: <strong className="font-bold">{`${mios[0].dia} · ${mios[0].turno}`}</strong>, {mios[0].horario}
                  </>
                ) : (
                  "No tienes turnos en los próximos 7 días."
                )}
              </p>

              <Seccion titulo={abiertas.length ? `Necesitan reemplazo · ${abiertas.length}` : "Reemplazos"}>
                {abiertas.length === 0 ? (
                  <p className="m-0 text-sm text-[#606060]">Nadie está pidiendo que le cubran un turno.</p>
                ) : (
                  abiertas.map((s) => (
                    <div key={s.id} className="rounded-[21px] border-2 border-[#502b1c] p-3.5 flex flex-col gap-2" style={{ background: s.mia ? PAPEL : AMARILLO }}>
                      <div className="flex items-start gap-2">
                        <HandHelping size={20} className="shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <p className="m-0 font-slab text-[15px] leading-5">
                            {s.dia} · {s.turno}
                          </p>
                          <p className="m-0 text-[13px] leading-[18px]">
                            {s.horario} · {s.mia ? "tú pediste reemplazo" : `pide ${s.solicitante}`}
                          </p>
                          {s.motivo ? <p className="m-0 text-[13px] leading-[18px] italic">«{s.motivo}»</p> : null}
                        </div>
                      </div>
                      {s.mia ? (
                        <button type="button" className={cn(pill, "self-start")} disabled={ocupado === s.id} onClick={() => void cancelar(s)}>
                          <X size={16} /> Ya no lo necesito
                        </button>
                      ) : s.noPuede ? (
                        <p className="m-0 text-xs leading-4">{s.noPuede}</p>
                      ) : (
                        <button
                          type="button"
                          className="self-start inline-flex items-center gap-1.5 rounded-full px-4 min-h-11 text-sm font-bold disabled:opacity-40"
                          style={{ background: CAFE, color: CREMA }}
                          disabled={ocupado === s.id}
                          onClick={() => void cubrir(s)}
                        >
                          <UserRoundCheck size={18} /> Yo lo cubro
                        </button>
                      )}
                    </div>
                  ))
                )}
                {resueltas.slice(-3).map((s) => (
                  <p key={s.id} className="m-0 text-xs leading-4 text-[#606060] flex items-center gap-1.5">
                    <Check size={14} /> {s.cubiertoPor} cubre a {s.solicitante} · {s.dia.toLowerCase()} {s.turno}
                  </p>
                ))}
              </Seccion>

              <Seccion titulo="Próximos 7 días">
                <Semana filas={panel.semana} onPedir={(f) => void enviar(`Necesito que me cubran el turno ${f.turno} del ${f.dia.toLowerCase()} (${f.fecha}).`)} />
              </Seccion>

              {mensajes.length === 0 ? (
                <p className="m-0 mt-1 text-[15px] leading-[21px] font-light">
                  Pregúntame quién trabaja cuándo, o dime si necesitas que alguien te cubra.
                </p>
              ) : null}
            </>
          ) : null}

          {mensajes.map((m, i) =>
            m.rol === "user" ? (
              <div key={m.id} className="self-end max-w-[80%] whitespace-pre-wrap break-words px-3.5 py-2.5 text-[15px] leading-[21px] rounded-[21px] rounded-br-md" style={{ background: CAFE, color: CREMA }}>
                {m.contenido}
              </div>
            ) : (
              <Respuesta key={m.id} m={m} escribiendo={enviando && i === mensajes.length - 1} />
            ),
          )}
          <div ref={finRef} />
        </div>
      </div>

      <footer className="shrink-0 px-3 pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] max-w-2xl w-full mx-auto flex flex-col gap-2.5">
        <div className="flex gap-2 overflow-x-auto -mx-3 px-3 [scrollbar-width:none]">
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("¿Quién trabaja hoy y mañana?")}>
            <Users size={16} /> ¿Quién trabaja?
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("¿Cuáles son mis próximos turnos?")}>
            <CalendarDays size={16} /> Mis turnos
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("Necesito que alguien me cubra un turno.")}>
            <HandHelping size={16} /> Que me cubran
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("¿Hay turnos que pueda cubrir?")}>
            <UserRoundCheck size={16} /> Puedo cubrir
          </button>
        </div>
        <form
          className="flex items-end gap-2 rounded-[26px] border-2 border-[#502b1c] pl-4 pr-1.5 py-1.5"
          style={{ background: PAPEL }}
          onSubmit={(e) => {
            e.preventDefault();
            void enviar(texto);
          }}
        >
          <textarea
            ref={inputRef}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void enviar(texto);
              }
            }}
            rows={1}
            placeholder="Escríbele a Payo…"
            aria-label="Tu mensaje"
            className="flex-1 resize-none bg-transparent outline-none focus-visible:outline-none py-2 text-base max-h-40 placeholder:text-[#606060]"
          />
          {enviando ? (
            <button type="button" onClick={() => abortRef.current?.abort()} aria-label="Detener" className="size-10 shrink-0 grid place-items-center rounded-full" style={{ background: CAFE, color: CREMA }}>
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button type="submit" disabled={!texto.trim()} aria-label="Enviar" className="size-10 shrink-0 grid place-items-center rounded-full disabled:opacity-35" style={{ background: CAFE, color: CREMA }}>
              <ArrowUp size={20} strokeWidth={2.6} />
            </button>
          )}
        </form>
      </footer>

      {menu ? (
        <div className="fixed inset-0 z-40 flex">
          <nav aria-label="Menú" className="relative w-[82%] max-w-80 h-full flex flex-col gap-4 px-4 pt-4 pb-[max(20px,env(safe-area-inset-bottom))]" style={{ background: CAFE, color: CREMA }}>
            <div className="flex items-center gap-3">
              <div className="size-12 shrink-0 rounded-full grid place-items-center font-slab text-base" style={{ background: AMARILLO, color: CAFE }}>
                {inicialesDe(nombreCompleto)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="m-0 font-slab text-base leading-5 truncate">{nombreCompleto}</p>
                <p className="m-0 text-[13px] leading-[18px] text-[#cabeaf]">Payo · {sede}</p>
              </div>
              <button type="button" onClick={() => setMenu(false)} aria-label="Cerrar menú" className="size-10 grid place-items-center rounded-full">
                <X size={20} />
              </button>
            </div>
            <button type="button" onClick={nuevoChat} className="flex items-center gap-3 px-3 py-3 rounded-[14px] font-bold text-[15px] text-left" style={{ background: AMARILLO, color: CAFE }}>
              <MessageCircle size={20} /> Inicio
            </button>
            <div className="h-0.5 bg-[#f9f7e8]/20" />
            <div className="flex-1 min-h-0 flex flex-col">
              <p className="m-0 mb-1.5 ml-3 font-slab text-[11px] leading-[14px] uppercase text-[#cabeaf]">Conversaciones</p>
              <div className="flex-1 min-h-0 overflow-y-auto">
                {convs.length === 0 ? <p className="m-0 px-3 py-2 text-sm text-[#cabeaf]">Aquí quedan tus conversaciones con Payo.</p> : null}
                {convs.map((c) => (
                  <div key={c.id} className={cn("flex items-center rounded-xl", c.id === actual && "bg-[#f9f7e8]/12")}>
                    <button type="button" onClick={() => void abrir(c.id)} className="flex-1 min-w-0 text-left px-3 py-2.5 text-sm truncate">
                      {c.titulo}
                    </button>
                    <button type="button" onClick={() => void borrar(c.id)} aria-label={`Borrar «${c.titulo}»`} className="size-10 grid place-items-center text-[#cabeaf]">
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </nav>
          <button type="button" aria-label="Cerrar menú" className="flex-1 bg-[#502b1c]/35" onClick={() => setMenu(false)} />
        </div>
      ) : null}
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 mt-1">
      <h2 className="m-0 font-slab text-[11px] leading-[14px] uppercase font-normal">{titulo}</h2>
      {children}
    </section>
  );
}

/** The next 7 days, one row per day: each turno and who's on it; mine highlighted with «Pedir reemplazo». */
function Semana({ filas, onPedir }: { filas: FilaTurno[]; onPedir: (f: FilaTurno) => void }) {
  const dias = React.useMemo(() => {
    const m = new Map<string, FilaTurno[]>();
    for (const f of filas) m.set(f.fecha, [...(m.get(f.fecha) ?? []), f]);
    return [...m.entries()];
  }, [filas]);
  if (!dias.length) return <p className="m-0 text-sm text-[#606060]">No hay turnos publicados.</p>;
  return (
    <div className="rounded-[21px] border-2 border-[#502b1c] overflow-hidden" style={{ background: PAPEL }}>
      {dias.map(([fecha, turnos], i) => (
        <div key={fecha} className={cn("flex gap-3 px-3.5 py-2.5", i > 0 && "border-t border-[#502b1c]/15")}>
          <p className="m-0 w-14 shrink-0 font-slab text-[13px] leading-5">{turnos[0].dia === "Hoy" || turnos[0].dia === "Mañana" ? turnos[0].dia : turnos[0].corto}</p>
          <div className="flex-1 min-w-0 flex flex-col gap-1">
            {turnos.map((f) => (
              <div key={f.templateId} className={cn("flex items-center gap-2 text-[13px] leading-[18px]", f.pasado && "opacity-50")}>
                <span className="w-[68px] shrink-0 text-[#606060]">{f.turno}</span>
                <span className={cn("flex-1 min-w-0 truncate", f.mio && "font-bold")}>{f.mio ? "Tú" : (f.persona ?? "Sin asignar")}</span>
                {f.mio && !f.empezo ? (
                  <button type="button" onClick={() => onPedir(f)} className="shrink-0 rounded-full border-2 border-[#502b1c] px-2 py-0.5 text-[11px] font-bold" style={{ background: AMARILLO }}>
                    Que me cubran
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function inicialesDe(n: string): string {
  const p = n.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p[1]?.[0] ?? p[0]?.[1] ?? "")).toUpperCase() || "··";
}

function Respuesta({ m, escribiendo }: { m: MensajeChat; escribiendo: boolean }) {
  const bloques = React.useMemo(() => parseMarkdown(m.contenido), [m.contenido]);
  return (
    <div className="flex gap-2.5 items-start">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon.svg" alt="" width={30} height={30} className="size-[30px] rounded-full shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 text-[15px] leading-[22px] break-words">
        {m.contenido ? (
          bloques.map((b, i) => <BloqueVista key={i} b={b} />)
        ) : escribiendo ? (
          <span className="inline-flex gap-1 py-2" aria-label="Pensando">
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-2 rounded-full bg-[#502b1c]/60 animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </span>
        ) : null}
      </div>
    </div>
  );
}
