"use client";

import * as React from "react";
import { ArrowUp, Camera, CalendarDays, Package, LogOut, KeyRound, FileText, Wallet, Check, ChevronLeft, ChevronRight, Loader2, Mic, HandHelping, Menu, MessageCircle, Plus, Square, ThumbsDown, ThumbsUp, Trash2, UserRoundCheck, Users, X } from "lucide-react";
import { toast } from "@/components/ui";
import { cn } from "@/lib/utils";
import { parseMarkdown } from "@/lib/asistente/markdown";
import type { ConversacionResumen, MensajeChat } from "@/lib/asistente/tipos";
import { borrarConversacion, calificarRespuesta, cargarConversacion } from "@/app/turno/ayuda/actions";
import { BloqueVista } from "@/app/turno/ayuda/ayuda-screen";
import { signOutLocal } from "@/app/login/actions";
import { calendarioPayo, cancelarSolicitud, comprobantePayo, conversacionesPayo, cubrirTurno, miCodigo, refrescarPanel, subirFotoPayo, transcribirVoz } from "./actions";
import { HorasEquipo } from "./horas-equipo";
import { ReporteSemanal } from "./reporte-semanal";
import type { CalendarioPayo, FilaTurno, PanelPayo, TarjetaComprobante, TarjetaSolicitud } from "./panel";

// Café Pa' Yo design system (same as «Hoy», /turno/chat).
const CREMA = "#f9f7e8";
const PAPEL = "#fffdf2";
const CAFE = "#502b1c";
const AMARILLO = "#f1a900";
const DISPLAY: React.CSSProperties = { fontFamily: "var(--pym-display), 'Arial Black', sans-serif" };
const pill = "inline-flex items-center gap-1.5 shrink-0 rounded-full border-2 border-[#502b1c] px-3 min-h-10 text-[15px] font-bold text-[#502b1c] disabled:opacity-40";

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
  // Photos waiting to go with the next message (invoice, what arrived…).
  const [fotos, setFotos] = React.useState<{ path: string; url: string }[]>([]);
  const [subiendo, setSubiendo] = React.useState(0);
  const fotoRef = React.useRef<HTMLInputElement>(null);
  const envioRef = React.useRef(0);
  async function agregarFotos(files: FileList | null) {
    const lista = Array.from(files ?? []).slice(0, Math.max(0, 4 - fotos.length));
    for (const f of lista) {
      setSubiendo((n) => n + 1);
      try {
        const fd = new FormData();
        fd.append("file", await achicarFoto(f), "foto.jpg");
        const r = await subirFotoPayo(fd);
        if (r.ok) setFotos((fs) => [...fs, { path: r.path, url: r.url }]);
        else toast(r.error, "late");
      } catch {
        toast("No se pudo leer la foto.", "late");
      } finally {
        setSubiendo((n) => n - 1);
      }
    }
  }
  const [menu, setMenu] = React.useState(false);
  const [ocupado, setOcupado] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const finRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const enviarRef = React.useRef<(q: string) => void>(() => {});
  const voz = useVoz(enviarRef);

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
    const adj = fotos;
    if ((!q && !adj.length) || enviando || subiendo) return;
    // A slow reload from an earlier send must not wipe a newer one.
    const envio = ++envioRef.current;
    setTexto("");
    setFotos([]);
    setEnviando(true);
    const tempUser: MensajeChat = { id: `u-${Date.now()}`, rol: "user", contenido: q, util: null, ...(adj.length ? { adjuntos: adj.map((f) => f.path), fotos: adj.map((f) => f.url) } : {}) };
    const tempBot: MensajeChat = { id: `a-${Date.now()}`, rol: "assistant", contenido: "", util: null };
    setMensajes((m) => [...m, tempUser, tempBot]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let convId = actual;
    try {
      const res = await fetch("/api/payo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversacionId: actual, pregunta: q, ...(adj.length ? { fotos: adj.map((f) => f.path) } : {}) }),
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
        if (ms && ms.length && envio === envioRef.current) setMensajes((cur) => (cur.some((x) => x.id === tempBot.id) ? ms : cur));
        if (cs) setConvs(cs);
      }
    }
  }

  enviarRef.current = (q: string) => void enviar(q);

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
        <img src="/brand/cafe-payo-icono.svg" alt="Café Pa' Yo" width={44} height={32} className="h-8 w-11 shrink-0 object-contain" />
        <div className="flex-1 min-w-0">
          <p className="m-0 font-slab text-[17px] leading-[21px] truncate">{tituloChat ?? "Payo"}</p>
          <p className="m-0 text-sm leading-5 text-[#606060] truncate">Turnos · {sede}</p>
        </div>
        <button type="button" onClick={nuevoChat} aria-label="Inicio" className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]" style={{ background: AMARILLO }}>
          <Plus size={20} strokeWidth={2.4} />
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-4 pt-1.5 pb-6 flex flex-col gap-3">
          {!actual ? (
            <>
              <h1 className="m-0 mt-1 uppercase text-[38px] leading-[36px] font-normal" style={DISPLAY}>
                {panel.saludo}
                {nombre ? `, ${nombre}` : ""}
              </h1>
              {!panel.enTablet && <CodigoTablet />}
              {panel.equipo && <HorasEquipo inicial={panel.equipo} />}
              {panel.reportes && <ReporteSemanal inicial={panel.reportes} />}
              <SiguienteTurno fila={mios[0] ?? null} onPedir={(f) => void enviar(`Necesito que me cubran el turno ${f.turno} del ${f.dia.toLowerCase()} (${f.fecha}).`)} />
              <Dinero d={panel.dinero} />
              <HorasDeLaSemana h={panel.horas} />
              {panel.comprobantes.length > 0 && (
                <Seccion titulo="Mis comprobantes de pago">
                  {panel.comprobantes.map((c) => (
                    <ComprobanteCard key={c.id} c={c} />
                  ))}
                </Seccion>
              )}

              <Seccion titulo="¿Qué necesitas?">
                <div className="grid grid-cols-2 gap-2.5">
                  <Accion icono={<CalendarDays size={22} />} titulo="Mi calendario" sub="Tus turnos del mes" onClick={() => void enviar("Muéstrame mi calendario")} disabled={enviando} />
                  <Accion icono={<Users size={22} />} titulo="¿Quién trabaja?" sub="Hoy y mañana" onClick={() => void enviar("¿Quién trabaja hoy y mañana?")} disabled={enviando} />
                  <Accion
                    icono={<Wallet size={22} />}
                    titulo={panel.esAdmin ? "Pagos" : "Mis pagos"}
                    sub={panel.esAdmin ? "Comprobantes y adelantos" : "Tus comprobantes"}
                    onClick={() => void enviar(panel.esAdmin ? "Muéstrame los pagos de la semana" : "Muéstrame mis comprobantes de pago")}
                    disabled={enviando}
                  />
                  <Accion
                    icono={<Package size={22} />}
                    titulo="Pedidos"
                    sub={panel.esAdmin && !panel.enTablet ? "Por pedir, confirmados y recibidos" : "Confirmados y recibidos"}
                    onClick={() => { window.location.href = "/payo/pedidos"; }}
                  />
                  <Accion icono={<HandHelping size={22} />} titulo="Que me cubran" sub="Pedir reemplazo" onClick={() => void enviar("Necesito que alguien me cubra un turno.")} disabled={enviando} />
                  <Accion
                    icono={<UserRoundCheck size={22} />}
                    titulo="Puedo cubrir"
                    sub={abiertas.length ? `${abiertas.length} ${abiertas.length === 1 ? "turno libre" : "turnos libres"}` : "Ver turnos libres"}
                    onClick={() => void enviar("¿Hay turnos que pueda cubrir?")}
                    disabled={enviando}
                  />
                </div>
              </Seccion>

              <Seccion titulo={abiertas.length ? `Necesitan reemplazo · ${abiertas.length}` : "Reemplazos"}>
                {abiertas.length === 0 ? (
                  <p className="m-0 text-base text-[#606060]">Nadie está pidiendo que le cubran un turno.</p>
                ) : (
                  abiertas.map((s) => (
                    <div key={s.id} className="rounded-[21px] border-2 border-[#502b1c] p-3.5 flex flex-col gap-2" style={{ background: s.mia ? PAPEL : AMARILLO }}>
                      <div className="flex items-start gap-2">
                        <HandHelping size={20} className="shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0">
                          <p className="m-0 font-slab text-[17px] leading-6">
                            {s.dia} · {s.turno}
                          </p>
                          <p className="m-0 text-[15px] leading-[21px]">
                            {s.horario} · {s.mia ? "tú pediste reemplazo" : `pide ${s.solicitante}`}
                          </p>
                          {s.motivo ? <p className="m-0 text-[15px] leading-[21px] italic">«{s.motivo}»</p> : null}
                        </div>
                      </div>
                      {s.mia ? (
                        <button type="button" className={cn(pill, "self-start")} disabled={ocupado === s.id} onClick={() => void cancelar(s)}>
                          <X size={16} /> Ya no lo necesito
                        </button>
                      ) : s.noPuede ? (
                        <p className="m-0 text-sm leading-5">{s.noPuede}</p>
                      ) : (
                        <button
                          type="button"
                          className="self-start inline-flex items-center gap-1.5 rounded-full px-4 min-h-11 text-base font-bold disabled:opacity-40"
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
                  <p key={s.id} className="m-0 text-sm leading-5 text-[#606060] flex items-center gap-1.5">
                    <Check size={14} /> {s.cubiertoPor} cubre a {s.solicitante} · {s.dia.toLowerCase()} {s.turno}
                  </p>
                ))}
              </Seccion>

              {mensajes.length === 0 ? (
                <p className="m-0 mt-1 text-[17px] leading-[24px] font-light">
                  O escríbeme o háblame: «¿quién abre el sábado?», «necesito que me cubran el jueves».
                </p>
              ) : null}
            </>
          ) : null}

          {mensajes.map((m, i) =>
            m.rol === "user" ? (
              <div key={m.id} className="self-end max-w-[80%] flex flex-col items-end gap-1.5">
                {m.fotos?.length ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {m.fotos.map((u, k) =>
                      u ? (
                        <a key={k} href={u} target="_blank" rel="noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                          <img src={u} alt={`Foto ${k + 1}`} className="size-24 rounded-2xl object-cover border-2" style={{ borderColor: CAFE }} />
                        </a>
                      ) : null,
                    )}
                  </div>
                ) : null}
                {m.contenido && !(m.fotos?.length && m.contenido === "(Te mando estas fotos.)") ? (
                  <div className={cn("whitespace-pre-wrap break-words px-3.5 py-2.5 text-[17px] leading-[24px] rounded-[21px] rounded-br-md", m.id.startsWith("u-") && "payo-send")} style={{ background: CAFE, color: CREMA }}>
                    {m.contenido}
                  </div>
                ) : null}
              </div>
            ) : (
              <Respuesta key={m.id} m={m} conversacion={actual} escribiendo={enviando && i === mensajes.length - 1} />
            ),
          )}
          <div ref={finRef} />
        </div>
      </div>

      <footer className="shrink-0 px-3 pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] max-w-2xl w-full mx-auto flex flex-col gap-2.5">
        <div className={cn("flex gap-2 overflow-x-auto -mx-3 px-3 [scrollbar-width:none]", !actual && mensajes.length === 0 && "hidden")}>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("¿Quién trabaja hoy y mañana?")}>
            <Users size={16} /> ¿Quién trabaja?
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("Muéstrame mi calendario")}>
            <CalendarDays size={16} /> Mis turnos
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("Necesito que alguien me cubra un turno.")}>
            <HandHelping size={16} /> Que me cubran
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("¿Hay turnos que pueda cubrir?")}>
            <UserRoundCheck size={16} /> Puedo cubrir
          </button>
          <button type="button" className={pill} disabled={enviando} onClick={() => void enviar("Llegó un pedido de un proveedor.")}>
            <Package size={16} /> Llegó un pedido
          </button>
        </div>
        {fotos.length || subiendo ? (
          <div className="flex gap-2 overflow-x-auto">
            {fotos.map((f, k) => (
              <div key={f.path} className="relative shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL */}
                <img src={f.url} alt={`Foto ${k + 1}`} className="size-16 rounded-xl object-cover border-2" style={{ borderColor: CAFE }} />
                <button type="button" aria-label={`Quitar foto ${k + 1}`} onClick={() => setFotos((fs) => fs.filter((x) => x.path !== f.path))} className="absolute -top-1.5 -right-1.5 size-6 grid place-items-center rounded-full" style={{ background: CAFE, color: CREMA }}>
                  <X size={14} />
                </button>
              </div>
            ))}
            {subiendo ? (
              <div className="size-16 shrink-0 grid place-items-center rounded-xl border-2 border-dashed" style={{ borderColor: CAFE }}>
                <Loader2 size={20} className="animate-spin" />
              </div>
            ) : null}
          </div>
        ) : null}
        <input ref={fotoRef} type="file" accept="image/*" multiple hidden onChange={(e) => { void agregarFotos(e.target.files); e.target.value = ""; }} />
        <form
          className="flex items-end gap-2 rounded-[26px] border-2 border-[#502b1c] pl-1.5 pr-1.5 py-1.5"
          style={{ background: PAPEL }}
          onSubmit={(e) => {
            e.preventDefault();
            void enviar(texto);
          }}
        >
          <button type="button" onClick={() => fotoRef.current?.click()} disabled={enviando || fotos.length >= 4} aria-label="Adjuntar foto" className="size-10 shrink-0 grid place-items-center rounded-full disabled:opacity-35" style={{ color: CAFE }}>
            <Camera size={22} strokeWidth={2.2} />
          </button>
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
            placeholder={voz.estado === "grabando" ? "Te escucho…" : voz.estado === "transcribiendo" ? "Escribiendo lo que dijiste…" : "Escríbele o háblale a Payo…"}
            readOnly={voz.estado !== "quieto"}
            aria-label="Tu mensaje"
            style={{ outline: "none" }}
            className="flex-1 resize-none bg-transparent py-2 text-lg max-h-40 placeholder:text-[#606060]"
          />
          {voz.estado !== "quieto" ? (
            <button
              type="button"
              onClick={voz.detener}
              disabled={voz.estado === "transcribiendo"}
              aria-label={voz.estado === "grabando" ? "Terminar y enviar" : "Transcribiendo"}
              className="h-10 shrink-0 flex items-center gap-1.5 rounded-full pl-3 pr-3.5 text-base font-bold"
              style={{ background: voz.estado === "grabando" ? "#c0392b" : CAFE, color: CREMA }}
            >
              {voz.estado === "grabando" ? (
                <>
                  <span className="size-2.5 rounded-full bg-white animate-pulse" />
                  {voz.segundos}s · Enviar
                </>
              ) : (
                <Loader2 size={18} className="animate-spin" />
              )}
            </button>
          ) : enviando ? (
            <button type="button" onClick={() => abortRef.current?.abort()} aria-label="Detener" className="size-10 shrink-0 grid place-items-center rounded-full" style={{ background: CAFE, color: CREMA }}>
              <Square size={14} fill="currentColor" />
            </button>
          ) : !texto.trim() && !fotos.length && voz.soportado ? (
            <button type="button" onClick={voz.empezar} aria-label="Hablar" className="size-10 shrink-0 grid place-items-center rounded-full" style={{ background: AMARILLO, color: CAFE }}>
              <Mic size={20} strokeWidth={2.4} />
            </button>
          ) : (
            <button type="submit" disabled={(!texto.trim() && !fotos.length) || subiendo > 0} aria-label="Enviar" className="size-10 shrink-0 grid place-items-center rounded-full transition-transform active:scale-90 disabled:opacity-35" style={{ background: CAFE, color: CREMA }}>
              <ArrowUp size={20} strokeWidth={2.6} />
            </button>
          )}
        </form>
      </footer>

      <div className={cn("fixed inset-0 z-40 flex", !menu && "pointer-events-none")} aria-hidden={!menu} inert={!menu}>
        <div
          className={cn("absolute inset-0 bg-[#502b1c]/35 transition-opacity duration-300 motion-reduce:transition-none", menu ? "opacity-100" : "opacity-0")}
          onClick={() => setMenu(false)}
        />
        <nav
          aria-label="Menú"
          className={cn(
            "relative w-[82%] max-w-80 h-full flex flex-col gap-4 px-4 pt-4 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            menu ? "translate-x-0" : "-translate-x-full",
          )}
          style={{ background: CAFE, color: CREMA }}
        >
            <div className="flex items-center gap-3">
              <div className="size-12 shrink-0 rounded-full grid place-items-center font-slab text-lg" style={{ background: AMARILLO, color: CAFE }}>
                {inicialesDe(nombreCompleto)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="m-0 font-slab text-lg leading-6 truncate">{nombreCompleto}</p>
                <p className="m-0 text-[15px] leading-[21px] text-[#cabeaf]">Payo · {sede}</p>
              </div>
              <button type="button" onClick={() => setMenu(false)} aria-label="Cerrar menú" className="size-10 grid place-items-center rounded-full">
                <X size={20} />
              </button>
            </div>
            <button type="button" onClick={nuevoChat} className="flex items-center gap-3 px-3 py-3 rounded-[14px] border-2 border-[#f9f7e8] font-bold text-[17px] text-left active:bg-[#f9f7e8]/10">
              <MessageCircle size={20} /> Inicio
            </button>
            <div className="h-0.5 bg-[#f9f7e8]/20" />
            <div className="flex-1 min-h-0 flex flex-col">
              <p className="m-0 mb-1.5 ml-3 font-slab text-[13px] leading-[17px] uppercase text-[#cabeaf]">Conversaciones</p>
              <div className="flex-1 min-h-0 overflow-y-auto">
                {convs.length === 0 ? <p className="m-0 px-3 py-2 text-base text-[#cabeaf]">Aquí quedan tus conversaciones con Payo.</p> : null}
                {convs.map((c) => (
                  <div key={c.id} className="flex items-center rounded-xl transition-colors" style={c.id === actual ? { background: AMARILLO, color: CAFE } : undefined}>
                    <button
                      type="button"
                      onClick={() => void abrir(c.id)}
                      aria-current={c.id === actual ? "page" : undefined}
                      className={cn("flex-1 min-w-0 text-left px-3 py-2.5 text-base truncate", c.id === actual && "font-bold")}
                    >
                      {c.titulo}
                    </button>
                    <button type="button" onClick={() => void borrar(c.id)} aria-label={`Borrar «${c.titulo}»`} className={cn("size-10 grid place-items-center", c.id === actual ? "text-[#502b1c]" : "text-[#cabeaf]")}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="h-0.5 bg-[#f9f7e8]/20" />
            <form action={signOutLocal}>
              <input type="hidden" name="next" value="/payo" />
              <button type="submit" className="w-full flex items-center gap-3 px-3 py-3 rounded-[14px] font-bold text-[17px] text-left active:bg-[#f9f7e8]/10">
                <LogOut size={20} /> Cerrar sesión
              </button>
            </form>
        </nav>
      </div>
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 mt-1">
      <h2 className="m-0 font-slab text-[13px] leading-[17px] uppercase font-normal">{titulo}</h2>
      {children}
    </section>
  );
}

function inicialesDe(n: string): string {
  const p = n.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p[1]?.[0] ?? p[0]?.[1] ?? "")).toUpperCase() || "··";
}

const MARCA_CAL = /^\s*\[\[calendario(?::(\d{4}-\d{2}))?\]\]\s*$/;

/** Text and `[[calendario]]` lines in order; a half-streamed `[[…` at the end is hidden. */
type Trozo = { t: "texto"; v: string } | { t: "cal"; mes?: string } | { t: "comp"; id: string };
const MARCA_HECHO = /^\s*\[\[hecho:.*\]\]\s*$/;
const MARCA_COMP = /^\s*\[\[comprobante:([0-9a-f-]{36})\]\]\s*$/i;

function trozos(contenido: string): Trozo[] {
  const limpio = contenido.replace(/\[\[[^\]\n]*\]?$/, "");
  const out: Trozo[] = [];
  let buf: string[] = [];
  const vaciar = () => {
    if (buf.join("").trim()) out.push({ t: "texto", v: buf.join("\n") });
    buf = [];
  };
  for (const linea of limpio.split("\n")) {
    if (MARCA_HECHO.test(linea)) continue; // what Payo did, kept for its own memory (lib/turnos-agente marcaHecho)
    const m = linea.match(MARCA_CAL);
    const c = linea.match(MARCA_COMP);
    if (m) {
      vaciar();
      out.push({ t: "cal", mes: m[1] });
    } else if (c) {
      vaciar();
      out.push({ t: "comp", id: c[1].toLowerCase() });
    } else buf.push(linea);
  }
  vaciar();
  return out;
}

function Texto({ v }: { v: string }) {
  const bloques = React.useMemo(() => parseMarkdown(v), [v]);
  return bloques.map((b, i) => <BloqueVista key={i} b={b} />);
}

function Respuesta({ m, conversacion, escribiendo }: { m: MensajeChat; conversacion: string | null; escribiendo: boolean }) {
  return (
    <div className={cn("flex gap-2.5 items-start", m.id.startsWith("a-") && "payo-reply")}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/cafe-payo-icono.svg" alt="" width={30} height={22} className="w-[30px] h-[22px] object-contain shrink-0 mt-1" />
      <div className="flex-1 min-w-0 text-[17px] leading-[25px] break-words">
        {m.contenido ? (
          trozos(m.contenido).map((p, i) =>
            p.t === "cal" ? <Calendario key={`c${i}`} mesInicial={p.mes} /> : p.t === "comp" ? <ComprobanteChat key={`p${i}`} id={p.id} /> : <Texto key={i} v={p.v} />,
          )
        ) : escribiendo ? (
          <span className="inline-flex gap-1 py-2" aria-label="Pensando">
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-2 rounded-full bg-[#502b1c]/60 animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </span>
        ) : null}
        {conversacion && m.contenido && !m.id.startsWith("a-") && <Calificar conversacion={conversacion} m={m} />}
      </div>
    </div>
  );
}

/** 👍/👎 under a saved reply; 👎 asks «¿Qué faltó?» (optional) for the nightly review. */
function Calificar({ conversacion, m }: { conversacion: string; m: MensajeChat }) {
  const [util, setUtil] = React.useState<1 | -1 | null>(m.util);
  const [nota, setNota] = React.useState("");
  const [pidiendo, setPidiendo] = React.useState(false);
  const [enviada, setEnviada] = React.useState(false);

  const votar = async (v: 1 | -1) => {
    const nuevo = util === v ? null : v;
    const antes = util;
    setUtil(nuevo);
    setPidiendo(nuevo === -1);
    setEnviada(false);
    const r = await calificarRespuesta(conversacion, m.id, nuevo).catch(() => ({ ok: false }));
    if (!r.ok) {
      setUtil(antes);
      setPidiendo(false);
      toast("No pude guardar tu opinión.", "late");
    }
  };
  const mandarNota = async () => {
    if (!nota.trim()) return setPidiendo(false);
    const r = await calificarRespuesta(conversacion, m.id, -1, nota).catch(() => ({ ok: false }));
    if (r.ok) {
      setEnviada(true);
      setPidiendo(false);
    } else toast("No pude guardar la nota.", "late");
  };

  const boton = "inline-flex items-center justify-center size-9 rounded-full transition-colors";
  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-1 -ml-2">
        <button type="button" aria-label="Me sirvió" aria-pressed={util === 1} onClick={() => void votar(1)} className={boton} style={{ color: util === 1 ? CAFE : "rgba(80,43,28,.45)", background: util === 1 ? "rgba(241,169,0,.25)" : "transparent" }}>
          <ThumbsUp className="size-[18px]" />
        </button>
        <button type="button" aria-label="No me sirvió" aria-pressed={util === -1} onClick={() => void votar(-1)} className={boton} style={{ color: util === -1 ? CAFE : "rgba(80,43,28,.45)", background: util === -1 ? "rgba(80,43,28,.12)" : "transparent" }}>
          <ThumbsDown className="size-[18px]" />
        </button>
        {enviada && <span className="text-[14px] text-[#502b1c]/60 ml-1">Gracias, Payo aprende de esto.</span>}
      </div>
      {pidiendo && (
        <form
          className="mt-1 flex gap-2 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void mandarNota();
          }}
        >
          <textarea
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            maxLength={500}
            rows={2}
            autoFocus
            placeholder="¿Qué faltó? (opcional)"
            className="flex-1 resize-none rounded-2xl border-2 border-[#502b1c]/20 bg-[#fffdf2] px-3 py-2 text-[16px] text-[#502b1c] placeholder:text-[#502b1c]/40"
            style={{ outline: "none" }}
          />
          <button type="submit" className="rounded-full px-4 min-h-10 text-[15px] font-bold" style={{ background: CAFE, color: CREMA }}>
            {nota.trim() ? "Enviar" : "Cerrar"}
          </button>
        </form>
      )}
    </div>
  );
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const SEMANA = ["L", "M", "M", "J", "V", "S", "D"];

function moverMes(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Month calendar inside a Payo reply: my turnos filled in café, today ringed,
 * tap a day to see who works it. Data is live (server action), not the
 * message, so an old conversation shows today's schedule.
 */
function Calendario({ mesInicial }: { mesInicial?: string }) {
  const [mes, setMes] = React.useState<string | undefined>(mesInicial);
  const [cal, setCal] = React.useState<CalendarioPayo | null>(null);
  const [error, setError] = React.useState(false);
  const [sel, setSel] = React.useState<string | null>(null);

  React.useEffect(() => {
    let vivo = true;
    calendarioPayo(mes)
      .then((c) => {
        if (!vivo) return;
        setError(false);
        setCal(c);
        setSel((s) => (s && s.startsWith(c.mes) ? s : c.hoy.startsWith(c.mes) ? c.hoy : (c.dias.find((d) => d.turnos.some((t) => t.mio))?.fecha ?? null)));
      })
      .catch(() => vivo && setError(true));
    return () => {
      vivo = false;
    };
  }, [mes]);

  if (error) return <p className="m-0 my-2 text-base text-[#606060]">No pude cargar el calendario.</p>;
  if (!cal) return <div className="my-2 h-[300px] rounded-[21px] border-2 border-[#502b1c]/20 animate-pulse" style={{ background: PAPEL }} />;

  const [y, m] = cal.mes.split("-").map(Number);
  const hueco = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const mios = cal.dias.filter((d) => d.turnos.some((t) => t.mio)).length;
  const dia = cal.dias.find((d) => d.fecha === sel) ?? null;

  return (
    <div className="my-2 rounded-[21px] border-2 border-[#502b1c] overflow-hidden" style={{ background: PAPEL }}>
      <div className="flex items-center gap-1 px-2 pt-2">
        <button type="button" onClick={() => setMes(moverMes(cal.mes, -1))} aria-label="Mes anterior" className="size-10 grid place-items-center rounded-full">
          <ChevronLeft size={20} />
        </button>
        <div className="flex-1 text-center">
          <p className="m-0 font-slab text-[17px] leading-6 capitalize">
            {MESES[m - 1]} {y}
          </p>
          <p className="m-0 text-[13px] leading-5 text-[#606060]">{mios ? `${mios} ${mios === 1 ? "turno tuyo" : "turnos tuyos"}` : "Sin turnos tuyos"}</p>
        </div>
        <button type="button" onClick={() => setMes(moverMes(cal.mes, 1))} aria-label="Mes siguiente" className="size-10 grid place-items-center rounded-full">
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 px-2.5 pt-1 pb-2.5">
        {SEMANA.map((d, i) => (
          <span key={i} className="text-center font-slab text-[12px] leading-6 text-[#606060]">
            {d}
          </span>
        ))}
        {Array.from({ length: hueco }, (_, i) => (
          <span key={`h${i}`} />
        ))}
        {cal.dias.map((d) => {
          const mio = d.turnos.some((t) => t.mio);
          const esHoy = d.fecha === cal.hoy;
          const pasado = d.fecha < cal.hoy;
          return (
            <button
              key={d.fecha}
              type="button"
              onClick={() => setSel(d.fecha)}
              aria-label={`${Number(d.fecha.slice(8))} de ${MESES[m - 1]}${mio ? ", tienes turno" : ""}`}
              aria-pressed={sel === d.fecha}
              className={cn(
                "relative aspect-square !min-h-0 rounded-xl grid place-items-center text-[15px] font-bold transition-colors",
                mio ? "text-[#f9f7e8]" : "text-[#502b1c]",
                pasado && "opacity-45",
                esHoy && "ring-2 ring-[#f1a900] ring-offset-1 ring-offset-[#fffdf2]",
                sel === d.fecha && !mio && "bg-[#502b1c]/10",
              )}
              style={mio ? { background: CAFE } : undefined}
            >
              {Number(d.fecha.slice(8))}
              {d.turnos.some((t) => t.persona) && !mio ? <span className="absolute bottom-1 size-1 rounded-full bg-[#502b1c]/35" /> : null}
            </button>
          );
        })}
      </div>
      {dia ? (
        <div className="border-t-2 border-[#502b1c] px-3.5 py-2.5 flex flex-col gap-1" style={{ background: CREMA }}>
          <p className="m-0 font-slab text-[14px] leading-5 uppercase">{diaLargo(dia.fecha, cal.hoy)}</p>
          {dia.turnos.length === 0 ? (
            <p className="m-0 text-[15px] leading-[21px] text-[#606060]">No hay turnos publicados.</p>
          ) : (
            dia.turnos.map((t) => (
              <div key={t.turno} className="flex items-start gap-2.5 text-[15px] leading-[21px]">
                <span className="size-2.5 shrink-0 rounded-full mt-1.5" style={{ background: t.mio ? CAFE : "transparent", border: `2px solid ${CAFE}` }} />
                <div className="flex-1 min-w-0">
                  <p className="m-0 flex justify-between gap-2">
                    <span>{t.turno}</span>
                    <span className={cn("min-w-0 truncate", t.mio && "font-bold")}>{t.mio ? "Tú" : (t.persona ?? "Sin asignar")}</span>
                  </p>
                  <p className="m-0 text-[14px] leading-5 text-[#606060]">{t.horario}</p>
                </div>
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

const DIAS_LARGOS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
function diaLargo(fecha: string, hoy: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const base = `${DIAS_LARGOS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} de ${MESES[m - 1]}`;
  return fecha === hoy ? `Hoy · ${base}` : base;
}

const MAX_SEG = 60;
const nada = () => () => {};

/**
 * Voice note for the composer: tap the mic, talk, tap «Enviar» (or it stops
 * at 60 s); the audio is transcribed on the server and sent as the message.
 */
function useVoz(alTexto: React.RefObject<(t: string) => void>) {
  const [estado, setEstado] = React.useState<"quieto" | "grabando" | "transcribiendo">("quieto");
  const [segundos, setSegundos] = React.useState(0);
  const soportado = React.useSyncExternalStore(
    nada,
    () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined",
    () => false,
  );
  const rec = React.useRef<MediaRecorder | null>(null);
  const reloj = React.useRef<ReturnType<typeof setInterval> | null>(null);

  const parar = React.useCallback(() => {
    if (reloj.current) clearInterval(reloj.current);
    reloj.current = null;
    if (rec.current?.state === "recording") rec.current.stop();
  }, []);

  React.useEffect(() => parar, [parar]);

  const empezar = React.useCallback(async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast("Permite el micrófono para hablarle a Payo", "late");
      return;
    }
    const tipo = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, tipo ? { mimeType: tipo } : undefined);
    const partes: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && partes.push(e.data);
    r.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(partes, { type: r.mimeType || "audio/webm" });
      if (blob.size < 1200) {
        setEstado("quieto");
        return;
      }
      setEstado("transcribiendo");
      const fd = new FormData();
      fd.append("audio", new File([blob], blob.type.includes("mp4") ? "voz.mp4" : "voz.webm", { type: blob.type }));
      const res = await transcribirVoz(fd).catch(() => ({ ok: false as const, error: "Sin conexión." }));
      setEstado("quieto");
      if (res.ok) alTexto.current(res.texto);
      else toast(res.error, "late");
    };
    rec.current = r;
    r.start();
    setSegundos(0);
    setEstado("grabando");
    reloj.current = setInterval(() => {
      setSegundos((s) => {
        if (s + 1 >= MAX_SEG) parar();
        return s + 1;
      });
    }, 1000);
  }, [parar, alTexto]);

  return { estado, segundos, soportado, empezar: () => void empezar(), detener: parar };
}

/** "$65.625" — deterministic (no Intl), same on server and phone. */
function cop(n: number): string {
  return `$${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

function horasTxt(h: number): string {
  return `${String(Math.round(h * 10) / 10).replace(".", ",")} h`;
}

/** Big café card: my next turno (today's counts until it ends). */
function SiguienteTurno({ fila, onPedir }: { fila: FilaTurno | null; onPedir: (f: FilaTurno) => void }) {
  return (
    <section className="rounded-[24px] p-4 flex flex-col gap-2" style={{ background: CAFE, color: CREMA }}>
      <p className="m-0 font-slab text-[13px] leading-[17px] uppercase text-[#cabeaf]">Tu siguiente turno</p>
      {fila ? (
        <>
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="m-0 uppercase text-[32px] leading-[32px]" style={DISPLAY}>
                {fila.dia === "Hoy" || fila.dia === "Mañana" ? fila.dia : fila.corto}
              </p>
              <p className="m-0 mt-1 text-[17px] leading-6">
                <strong className="font-bold">{fila.turno}</strong> · {fila.horario}
              </p>
            </div>
            {fila.empezo ? (
              <span className="shrink-0 rounded-full px-3 py-1 text-sm font-bold" style={{ background: AMARILLO, color: CAFE }}>
                En curso
              </span>
            ) : null}
          </div>
          {!fila.empezo ? (
            <button type="button" onClick={() => onPedir(fila)} className="self-start mt-1 inline-flex items-center gap-1.5 rounded-full border-2 border-[#f9f7e8]/60 px-3.5 min-h-10 text-[15px] font-bold">
              <HandHelping size={16} /> Que me cubran
            </button>
          ) : null}
        </>
      ) : (
        <p className="m-0 text-[17px] leading-6">No tienes turnos en los próximos 7 días.</p>
      )}
    </section>
  );
}

/**
 * «Tu código para la tablet»: 4 digits that change every minute; typed on the
 * shop tablet after tapping your name («Llegué»). Asked to the server each
 * minute (the secret never leaves it); hidden while the tab is in the background.
 */
function CodigoTablet() {
  const [c, setC] = React.useState<{ codigo: string; hasta: number } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [ahora, setAhora] = React.useState(() => Date.now());

  React.useEffect(() => {
    let vivo = true;
    let siguiente: number | undefined;
    async function pedir() {
      window.clearTimeout(siguiente);
      try {
        const r = await miCodigo();
        if (!vivo) return;
        if (r.ok) {
          setC({ codigo: r.codigo, hasta: Date.now() + r.cambiaEnMs });
          setError(null);
          siguiente = window.setTimeout(() => void pedir(), r.cambiaEnMs + 300);
        } else setError(r.error);
      } catch {
        if (!vivo) return;
        setError("Sin conexión: no pude traer tu código.");
        siguiente = window.setTimeout(() => void pedir(), 10_000);
      }
    }
    const onVis = () => {
      if (document.visibilityState === "visible") void pedir();
    };
    void pedir();
    document.addEventListener("visibilitychange", onVis);
    const tic = window.setInterval(() => setAhora(Date.now()), 500);
    return () => {
      vivo = false;
      window.clearTimeout(siguiente);
      window.clearInterval(tic);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const resta = c ? Math.max(0, Math.ceil((c.hasta - ahora) / 1000)) : 0;
  return (
    <section className="rounded-[24px] border-2 border-[#502b1c] p-4 flex items-center gap-4" style={{ background: PAPEL }} aria-live="polite">
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <p className="m-0 font-slab text-[13px] leading-[17px] uppercase flex items-center gap-1.5">
          <KeyRound size={15} strokeWidth={2.4} /> Tu código para la tablet
        </p>
        {error ? (
          <p className="m-0 text-[15px] leading-[21px]">{error}</p>
        ) : (
          <>
            <p className="m-0 font-slab text-[40px] leading-[44px] tracking-[0.18em] tabular-nums" aria-label={c ? `Código ${c.codigo.split("").join(" ")}` : "Cargando código"}>
              {c ? c.codigo : "····"}
            </p>
            <p className="m-0 text-[13px] leading-[18px]">En la tablet, en «Turnos», toca «Empezar turno» o «Terminar turno» y escríbelo. Cambia en {resta} s.</p>
          </>
        )}
      </div>
      <div className="relative size-14 shrink-0" aria-hidden>
        <svg viewBox="0 0 36 36" className="size-14 -rotate-90">
          <circle cx="18" cy="18" r="15" fill="none" stroke="#502b1c" strokeOpacity="0.15" strokeWidth="4" />
          <circle cx="18" cy="18" r="15" fill="none" stroke={AMARILLO} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(resta / 60) * 94.25} 94.25`} />
        </svg>
        <span className="absolute inset-0 grid place-items-center font-slab text-[13px] tabular-nums">{resta}</span>
      </div>
    </section>
  );
}

/** Yellow card: money earned and not paid yet; each turno handed over adds its hours × tarifa (AC-10). */
function Dinero({ d }: { d: PanelPayo["dinero"] }) {
  return (
    <section className="rounded-[24px] border-2 border-[#502b1c] p-4 flex flex-col gap-1" style={{ background: AMARILLO }}>
      <p className="m-0 font-slab text-[13px] leading-[17px] uppercase">Tu dinero acumulado</p>
      <p className="m-0 font-slab text-[34px] leading-[40px] tabular-nums">
        <span className="ui-money">{cop(d.monto)}</span>
      </p>
      <p className="m-0 text-[15px] leading-[21px]">
        {d.turnos ? `${d.turnos} ${d.turnos === 1 ? "turno" : "turnos"} · ${horasTxt(d.horas)} sin pagar` : "Aún no tienes turnos por pagar."}
      </p>
      {d.ultimo ? (
        <p className="m-0 text-[15px] leading-[21px] font-bold">
          +<span className="ui-money">{cop(d.ultimo.monto)}</span> · {d.ultimo.turno} {d.ultimo.dia.toLowerCase()}
        </p>
      ) : null}
      <p className="m-0 mt-1 text-[13px] leading-[18px]">Cada turno que entregas suma sus horas × <span className="ui-money">{cop(d.tarifa)}</span>.</p>
    </section>
  );
}

const LETRAS_DIA = ["L", "M", "M", "J", "V", "S", "D"];

/** «Tus horas de la semana»: hours handed over Monday → today (café bars) and the assigned ones still ahead (outlined). */
function HorasDeLaSemana({ h }: { h: PanelPayo["horas"] }) {
  const tope = Math.max(8, ...h.dias.map((d) => d.trabajadas + d.porTrabajar));
  const total = h.trabajadas + h.porTrabajar;
  return (
    <section className="rounded-[24px] border-2 border-[#502b1c] p-4 flex flex-col gap-1" style={{ background: PAPEL }}>
      <p className="m-0 font-slab text-[13px] leading-[17px] uppercase">Tus horas de la semana</p>
      <p className="m-0 font-slab text-[34px] leading-[40px] tabular-nums">{horasTxt(h.trabajadas)}</p>
      <p className="m-0 text-[15px] leading-[21px]">
        {h.turnos ? `${h.turnos} ${h.turnos === 1 ? "turno entregado" : "turnos entregados"}` : "Aún no has entregado turnos esta semana"}
        {h.porTrabajar ? ` · te faltan ${horasTxt(h.porTrabajar)} programadas` : ""}
      </p>
      {total > 0 && <p className="m-0 text-[15px] leading-[21px] font-bold">Total de la semana: {horasTxt(total)}</p>}
      <div className="mt-2 grid grid-cols-7 gap-1.5" role="list" aria-label="Horas por día">
        {h.dias.map((d, i) => {
          const esHoy = d.fecha === h.hoy;
          const alto = (n: number) => `${Math.round((n / tope) * 64)}px`;
          return (
            <div key={d.fecha} role="listitem" className="flex flex-col items-center gap-1" aria-label={`${LETRAS_DIA[i]}: ${horasTxt(d.trabajadas)} trabajadas${d.porTrabajar ? `, ${horasTxt(d.porTrabajar)} por trabajar` : ""}`}>
              <span className="text-[12px] leading-4 tabular-nums min-h-4">{d.trabajadas + d.porTrabajar ? String(Math.round((d.trabajadas + d.porTrabajar) * 10) / 10).replace(".", ",") : ""}</span>
              <div className="w-full h-16 flex flex-col justify-end">
                {d.porTrabajar > 0 && <div className="w-full rounded-t-md border-2 border-dashed border-[#502b1c]" style={{ height: alto(d.porTrabajar) }} />}
                {d.trabajadas > 0 && <div className={cn("w-full", d.porTrabajar > 0 ? "" : "rounded-t-md")} style={{ height: alto(d.trabajadas), background: CAFE }} />}
              </div>
              <span className={cn("text-[13px] leading-5 size-6 grid place-items-center rounded-full", esHoy && "font-bold")} style={esHoy ? { background: AMARILLO } : undefined}>
                {LETRAS_DIA[i]}
              </span>
            </div>
          );
        })}
      </div>
      <p className="m-0 mt-1 text-[13px] leading-[18px]">Café = turnos entregados · punteado = tus turnos que faltan.</p>
    </section>
  );
}

/** A weekly pay receipt: who, which week, the total and «Ver PDF» (the PDF opens in a new tab). */
function ComprobanteCard({ c }: { c: TarjetaComprobante }) {
  return (
    <div className="rounded-[21px] border-2 border-[#502b1c] p-3.5 flex items-center gap-3 my-1" style={{ background: c.nuevo ? AMARILLO : PAPEL }}>
      <FileText size={22} className="shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="m-0 font-slab text-[16px] leading-[21px]">{!c.mio ? c.persona : `Semana del ${c.semana}`}</p>
        <p className="m-0 text-[14px] leading-5">
          {!c.mio ? `Semana del ${c.semana} · ` : ""}
          {c.turnos} {c.turnos === 1 ? "turno" : "turnos"} · {horasTxt(c.horas)}
          {c.adelantos ? ` · −${cop(c.adelantos)} adelanto` : ""}
        </p>
        <p className="m-0 text-[20px] leading-7 tabular-nums" style={DISPLAY}>
          <span className="ui-money">{cop(c.neto)}</span>
        </p>
      </div>
      <a href={`/api/pagos/comprobante/${c.id}`} target="_blank" rel="noopener" className="shrink-0 inline-flex items-center rounded-full px-4 min-h-11 text-[15px] font-bold" style={{ background: CAFE, color: CREMA }}>
        Ver PDF
      </a>
    </div>
  );
}

/** [[comprobante:<id>]] in a reply → the card, if this person may see it. */
function ComprobanteChat({ id }: { id: string }) {
  const [c, setC] = React.useState<TarjetaComprobante | null | undefined>(undefined);
  React.useEffect(() => {
    let vivo = true;
    comprobantePayo(id)
      .then((r) => vivo && setC(r))
      .catch(() => vivo && setC(null));
    return () => {
      vivo = false;
    };
  }, [id]);
  if (c === undefined) return <div className="h-[92px] rounded-[21px] border-2 border-[#502b1c]/20 my-1 animate-pulse" />;
  if (!c) return null;
  return <ComprobanteCard c={c} />;
}

function Accion({ icono, titulo, sub, onClick, disabled }: { icono: React.ReactNode; titulo: string; sub: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex flex-col items-start gap-1.5 rounded-[20px] border-2 border-[#502b1c] p-3.5 text-left active:scale-[0.98] transition-transform disabled:opacity-40"
      style={{ background: PAPEL }}
    >
      {icono}
      <span className="font-slab text-[16px] leading-[21px]">{titulo}</span>
      <span className="text-[14px] leading-5 text-[#606060]">{sub}</span>
    </button>
  );
}

/** Shrink a camera photo to a JPEG the server takes (≤ 1600 px, ~0.5 MB) — same as the tablet's «Pedidos». */
async function achicarFoto(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/jpeg", 0.82));
}
