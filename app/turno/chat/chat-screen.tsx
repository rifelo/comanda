"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowUp,
  Boxes,
  CalendarClock,
  Check,
  ClipboardCheck,
  Copy,
  FileText,
  Menu,
  MessageCircle,
  Plus,
  ShoppingBag,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Users,
  Wallet,
  Wallet2,
  X,
} from "lucide-react";
import { toast } from "@/components/ui";
import { cn } from "@/lib/utils";
import { pesos } from "@/lib/pagos/barista";
import { parseMarkdown } from "@/lib/asistente/markdown";
import { codigosCitados, urlProcedimiento, type ConversacionResumen, type MensajeChat } from "@/lib/asistente/tipos";
import { borrarConversacion, calificarRespuesta, cargarConversacion, refrescarConversaciones } from "../ayuda/actions";
import { BloqueVista } from "../ayuda/ayuda-screen";

export type ResumenHoy = {
  saludo: string;
  nombre: string;
  nombreCompleto: string;
  rol: string;
  sede: string;
  fecha: string;
  turno: { id: string; nombre: string; horario: string; mio: boolean; abierto: boolean; cerrado: boolean } | null;
  tareas: { hechas: number; total: number; falta: string | null } | null;
  acumulado: { monto: number; turnos: number };
  proximo: { cuando: string; nombre: string; horario: string } | null;
};

type Fuentes = Record<string, { titulo: string; driveId: string }>;

// Café Pa' Yo design system (canvas «PA'YO · App del barista»).
const CREMA = "#f9f7e8";
const PAPEL = "#fffdf2";
const CAFE = "#502b1c";
const AMARILLO = "#f1a900";
const DISPLAY: React.CSSProperties = { fontFamily: "var(--pym-display), 'Arial Black', sans-serif" };
const pill = "inline-flex items-center gap-1.5 shrink-0 rounded-full border-2 border-[#502b1c] px-3 min-h-10 text-[13px] font-bold no-underline text-[#502b1c]";

export function ChatScreen({
  resumen: r,
  conversaciones: iniciales,
  inicial,
  fuentes,
}: {
  resumen: ResumenHoy;
  conversaciones: ConversacionResumen[];
  inicial: { id: string | null; mensajes: MensajeChat[] };
  fuentes: Fuentes;
}) {
  const [convs, setConvs] = React.useState(iniciales);
  const [actual, setActual] = React.useState<string | null>(inicial.id);
  const [mensajes, setMensajes] = React.useState<MensajeChat[]>(inicial.mensajes);
  const [texto, setTexto] = React.useState("");
  const [enviando, setEnviando] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const finRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const pegadoAbajo = React.useRef(true);

  const marcarUrl = (id: string | null) => window.history.replaceState(null, "", id ? `/turno/chat?c=${id}` : "/turno/chat");

  React.useEffect(() => {
    if (pegadoAbajo.current && mensajes.length) finRef.current?.scrollIntoView({ block: "end" });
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
  }

  async function abrir(id: string) {
    setMenu(false);
    if (id === actual) return;
    abortRef.current?.abort();
    setActual(id);
    setMensajes([]);
    marcarUrl(id);
    pegadoAbajo.current = true;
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
    pegadoAbajo.current = true;
    const tempUser: MensajeChat = { id: `u-${Date.now()}`, rol: "user", contenido: q, util: null };
    const tempBot: MensajeChat = { id: `a-${Date.now()}`, rol: "assistant", contenido: "", util: null };
    setMensajes((m) => [...m, tempUser, tempBot]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let convId = actual;
    try {
      const res = await fetch("/api/asistente", {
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
      let acumulado = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acumulado += dec.decode(value, { stream: true });
        const t = acumulado;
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
      if (convId) {
        const [ms, cs] = await Promise.all([cargarConversacion(convId), refrescarConversaciones()]).catch(() => [null, null] as const);
        if (ms && ms.length) setMensajes((cur) => (cur.some((x) => x.id === tempBot.id) ? ms : cur));
        if (cs) setConvs(cs);
      }
    }
  }

  async function calificar(m: MensajeChat, util: 1 | -1) {
    if (!actual || m.id.startsWith("a-")) return;
    const nuevo = m.util === util ? null : util;
    setMensajes((ms) => ms.map((x) => (x.id === m.id ? { ...x, util: nuevo } : x)));
    const res = await calificarRespuesta(actual, m.id, nuevo);
    if (!res.ok) toast("No se guardó la calificación", "late");
    else if (nuevo === -1) toast("Gracias. El administrador revisará esa respuesta.", "ok");
  }

  const t = r.turno;
  const q = t ? `?turno=${t.id}` : "";
  const sub = t ? `${r.fecha} · ${t.nombre} ${t.horario}` : `${r.fecha} · sin turno hoy`;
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
          <p className="m-0 font-slab text-[15px] leading-[18px] truncate">{tituloChat ?? "Hoy"}</p>
          <p className="m-0 text-xs leading-4 text-[#606060] truncate">{sub}</p>
        </div>
        <button
          type="button"
          onClick={nuevoChat}
          aria-label="Nueva conversación"
          className="size-11 shrink-0 grid place-items-center rounded-full border-2 border-[#502b1c]"
          style={{ background: AMARILLO }}
        >
          <Plus size={20} strokeWidth={2.4} />
        </button>
      </header>

      <div
        className="flex-1 min-h-0 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          pegadoAbajo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="max-w-2xl mx-auto px-4 pt-1.5 pb-6 flex flex-col gap-3">
          {!actual ? (
            <>
              <h1 className="m-0 mt-1 uppercase text-[34px] leading-[32px] font-normal" style={DISPLAY}>
                {r.saludo}
                {r.nombre ? `, ${r.nombre}` : ""}
              </h1>
              <p className="m-0 text-[15px] leading-[21px] font-light">
                {t && t.mio && !t.cerrado ? (
                  <>
                    Hoy te toca <strong className="font-bold">{t.nombre}</strong>. Esto es lo tuyo:
                  </>
                ) : r.proximo ? (
                  <>
                    Tu próximo turno: <strong className="font-bold">{`${r.proximo.cuando} · ${r.proximo.nombre}`}</strong>, {r.proximo.horario}.
                  </>
                ) : (
                  "Todavía no tienes turnos en el horario. Pregúntale al administrador."
                )}
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <Link
                  href="/turno/mis-turnos"
                  className="no-underline text-[#502b1c] rounded-[21px] border-2 border-[#502b1c] p-3.5 flex flex-col gap-1"
                  style={{ background: AMARILLO }}
                >
                  <span className="font-slab text-[11px] leading-[14px] uppercase">Llevas</span>
                  <span className="font-slab text-2xl leading-7 tabular-nums"><span className="ui-money">{pesos(r.acumulado.monto)}</span></span>
                  <span className="text-xs leading-4">
                    {r.acumulado.turnos} {r.acumulado.turnos === 1 ? "turno" : "turnos"} sin pagar
                  </span>
                </Link>
                {r.tareas && t ? (
                  <Link
                    href={`/turno/tareas${q}`}
                    className="no-underline text-[#502b1c] rounded-[21px] border-2 border-[#502b1c] p-3.5 flex flex-col gap-1 min-w-0"
                    style={{ background: PAPEL }}
                  >
                    <span className="font-slab text-[11px] leading-[14px] uppercase">Tareas</span>
                    <span className="font-slab text-2xl leading-7 tabular-nums">
                      {r.tareas.hechas} de {r.tareas.total}
                    </span>
                    <span className="text-xs leading-4 text-[#606060] line-clamp-2">{r.tareas.falta ? `Falta: ${r.tareas.falta}` : "¡Todo hecho!"}</span>
                  </Link>
                ) : (
                  <div className="rounded-[21px] border-2 border-[#502b1c] p-3.5 flex flex-col gap-1 min-w-0" style={{ background: PAPEL }}>
                    <span className="font-slab text-[11px] leading-[14px] uppercase">Próximo turno</span>
                    <span className="font-slab text-lg leading-6">{r.proximo ? r.proximo.cuando : "—"}</span>
                    <span className="text-xs leading-4 text-[#606060]">{r.proximo ? `${r.proximo.nombre} · ${r.proximo.horario}` : "Sin turnos asignados"}</span>
                  </div>
                )}
              </div>
              {mensajes.length === 0 ? (
                <p className="m-0 mt-2 text-[15px] leading-[21px] font-light">
                  Pregúntame lo que necesites: una receta, un paso en la tablet o cuánto llevas.
                </p>
              ) : null}
            </>
          ) : null}

          {mensajes.map((m, i) =>
            m.rol === "user" ? (
              <div
                key={m.id}
                className="self-end max-w-[80%] whitespace-pre-wrap break-words px-3.5 py-2.5 text-[15px] leading-[21px] rounded-[21px] rounded-br-md"
                style={{ background: CAFE, color: CREMA }}
              >
                {m.contenido}
              </div>
            ) : (
              <Respuesta key={m.id} m={m} fuentes={fuentes} escribiendo={enviando && i === mensajes.length - 1} onCalificar={(u) => void calificar(m, u)} />
            ),
          )}
          <div ref={finRef} />
        </div>
      </div>

      <footer className="shrink-0 px-3 pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] max-w-2xl w-full mx-auto flex flex-col gap-2.5">
        <div className="flex gap-2 overflow-x-auto -mx-3 px-3 [scrollbar-width:none]">
          {t && !t.cerrado ? (
            <Link href={t.abierto ? `/turno${q}` : `/turno/abrir${q}`} className={pill}>
              <ClipboardCheck size={16} /> {t.abierto ? "Ir al turno" : "Abrir turno"}
            </Link>
          ) : null}
          <button type="button" className={pill} onClick={() => void enviar("¿Cuánto llevo?")} disabled={enviando}>
            <Wallet size={16} /> ¿Cuánto llevo?
          </button>
          <button
            type="button"
            className={pill}
            onClick={() => {
              setTexto("¿Qué lleva un ");
              inputRef.current?.focus();
            }}
          >
            <MessageCircle size={16} /> Receta de…
          </button>
          <Link href="/turno/inventario" className={pill}>
            <Boxes size={16} /> Se acabó algo
          </Link>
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
            placeholder="Pregunta o pide algo…"
            aria-label="Tu pregunta"
            className="flex-1 resize-none bg-transparent outline-none focus-visible:outline-none py-2 text-base max-h-40 placeholder:text-[#606060]"
          />
          {enviando ? (
            <button type="button" onClick={() => abortRef.current?.abort()} aria-label="Detener" className="size-10 shrink-0 grid place-items-center rounded-full" style={{ background: CAFE, color: CREMA }}>
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!texto.trim()}
              aria-label="Enviar"
              className="size-10 shrink-0 grid place-items-center rounded-full disabled:opacity-35"
              style={{ background: CAFE, color: CREMA }}
            >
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
                {inicialesDe(r.nombreCompleto)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="m-0 font-slab text-base leading-5 truncate">{r.nombreCompleto}</p>
                <p className="m-0 text-[13px] leading-[18px] text-[#cabeaf]">
                  {r.rol} · {r.sede}
                </p>
              </div>
              <button type="button" onClick={() => setMenu(false)} aria-label="Cerrar menú" className="size-10 grid place-items-center rounded-full">
                <X size={20} />
              </button>
            </div>

            <div className="flex flex-col gap-1">
              <MenuLink href="/turno/chat" onClick={nuevoChat} activo icon={<MessageCircle size={20} />}>
                Hoy
              </MenuLink>
              <MenuLink href="/turno/mis-turnos" icon={<Wallet2 size={20} />} extra={pesos(r.acumulado.monto)}>
                Mis turnos y pagos
              </MenuLink>
              <MenuLink href="/payo" icon={<Users size={20} />}>
                Horario y reemplazos
              </MenuLink>
              <MenuLink href={`/turno${q}`} icon={<CalendarClock size={20} />}>
                Turno de hoy
              </MenuLink>
              <MenuLink href={`/turno/tareas${q}`} icon={<ClipboardCheck size={20} />} extra={r.tareas ? `${r.tareas.hechas}/${r.tareas.total}` : undefined}>
                Tareas
              </MenuLink>
              <MenuLink href="/turno/caja" icon={<ShoppingBag size={20} />}>
                Caja
              </MenuLink>
              <MenuLink href="/turno/inventario" icon={<Boxes size={20} />}>
                Inventario
              </MenuLink>
            </div>

            <div className="h-0.5 bg-[#f9f7e8]/20" />

            <div className="flex-1 min-h-0 flex flex-col">
              <p className="m-0 mb-1.5 ml-3 font-slab text-[11px] leading-[14px] uppercase text-[#cabeaf]">Conversaciones</p>
              <div className="flex-1 min-h-0 overflow-y-auto">
                {convs.length === 0 ? <p className="m-0 px-3 py-2 text-sm text-[#cabeaf]">Aquí quedan tus preguntas.</p> : null}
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

            <div className="flex items-center gap-3 p-3 rounded-[21px] border-2" style={{ borderColor: AMARILLO }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icons/icon.svg" alt="" width={40} height={40} className="size-10 rounded-full shrink-0" />
              <div className="min-w-0">
                <p className="m-0 text-xs leading-4 text-[#cabeaf]">Tu próximo turno</p>
                <p className="m-0 font-slab text-sm leading-[18px] truncate">{r.proximo ? `${r.proximo.cuando} · ${r.proximo.nombre}` : "Sin turnos asignados"}</p>
                {r.proximo ? <p className="m-0 text-xs leading-4">{r.proximo.horario}</p> : null}
              </div>
            </div>
          </nav>
          <button type="button" aria-label="Cerrar menú" className="flex-1 bg-[#502b1c]/35" onClick={() => setMenu(false)} />
        </div>
      ) : null}
    </div>
  );
}

function inicialesDe(nombre: string): string {
  const p = nombre.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? "") + (p[1]?.[0] ?? p[0]?.[1] ?? "")).toUpperCase() || "··";
}

function MenuLink({
  href,
  icon,
  extra,
  activo,
  onClick,
  children,
}: {
  href: string;
  icon: React.ReactNode;
  extra?: string;
  activo?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      aria-current={activo ? "page" : undefined}
      className={cn("flex items-center gap-3 px-3 py-3 rounded-[14px] no-underline font-bold text-[15px]", activo ? "text-[#502b1c]" : "text-[#f9f7e8]")}
      style={activo ? { background: AMARILLO } : undefined}
    >
      {icon}
      <span className="flex-1">{children}</span>
      {extra ? <span className={cn("font-slab text-xs", activo ? "" : "text-[#f1a900]")}>{extra}</span> : null}
    </Link>
  );
}

function Respuesta({ m, fuentes, escribiendo, onCalificar }: { m: MensajeChat; fuentes: Fuentes; escribiendo: boolean; onCalificar: (u: 1 | -1) => void }) {
  const [copiado, setCopiado] = React.useState(false);
  const bloques = React.useMemo(() => parseMarkdown(m.contenido), [m.contenido]);
  const citas = escribiendo ? [] : codigosCitados(m.contenido).filter((c) => fuentes[c]);
  return (
    <div className="flex gap-2.5 items-start">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon.svg" alt="" width={30} height={30} className="size-[30px] rounded-full shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 text-[15px] leading-[22px]">
        {m.contenido ? (
          <div className="break-words">
            {bloques.map((b, i) => (
              <BloqueVista key={i} b={b} />
            ))}
          </div>
        ) : (
          <span className="inline-flex gap-1 py-2" aria-label="Pensando">
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-2 rounded-full bg-[#502b1c]/60 animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </span>
        )}
        {citas.length ? (
          <div className="flex flex-wrap gap-2 mt-2.5">
            {citas.map((c) => (
              <a
                key={c}
                href={urlProcedimiento(fuentes[c].driveId)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#502b1c] px-2.5 py-0.5 font-slab text-[11px] leading-4 no-underline text-[#502b1c]"
              >
                <FileText size={12} /> {c} · {fuentes[c].titulo}
              </a>
            ))}
          </div>
        ) : null}
        {!escribiendo && m.contenido ? (
          <div className="flex gap-1 mt-1.5 text-[#606060]">
            <Mini
              label={copiado ? "Copiado" : "Copiar"}
              onClick={() => {
                void navigator.clipboard?.writeText(m.contenido).then(() => {
                  setCopiado(true);
                  setTimeout(() => setCopiado(false), 1500);
                });
              }}
            >
              {copiado ? <Check size={16} /> : <Copy size={16} />}
            </Mini>
            {!m.id.startsWith("a-") ? (
              <>
                <Mini label="Me sirvió" activo={m.util === 1} onClick={() => onCalificar(1)}>
                  <ThumbsUp size={16} />
                </Mini>
                <Mini label="No me sirvió" activo={m.util === -1} onClick={() => onCalificar(-1)}>
                  <ThumbsDown size={16} />
                </Mini>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Mini({ label, activo, onClick, children }: { label: string; activo?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={activo}
      className={cn("size-9 grid place-items-center rounded-full hover:text-[#502b1c]", activo && "text-[#502b1c] bg-[#f1a900]")}
    >
      {children}
    </button>
  );
}
