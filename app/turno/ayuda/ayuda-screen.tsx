"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUp, Check, Copy, FileText, Menu, PanelLeftClose, SquarePen, Square, ThumbsDown, ThumbsUp, Trash2, X } from "lucide-react";
import { AppLogo, Avatar, toast } from "@/components/ui";
import { cn } from "@/lib/utils";
import { parseMarkdown, type Bloque, type Inline } from "@/lib/asistente/markdown";
import { codigosCitados, urlProcedimiento, type ConversacionResumen, type MensajeChat } from "@/lib/asistente/tipos";
import { borrarConversacion, calificarRespuesta, cargarConversacion, refrescarConversaciones } from "./actions";

type Fuentes = Record<string, { titulo: string; driveId: string }>;

const SUGERENCIAS = [
  { titulo: "¿Cómo preparo el cold foam?", sub: "Receta de la tanda y cuánto va por bebida" },
  { titulo: "¿Qué lleva un latte frío?", sub: "Ingredientes y preparación por capas" },
  { titulo: "¿Cómo registro una merma?", sub: "Paso a paso en la tablet" },
  { titulo: "¿Qué hago al abrir el turno?", sub: "Mise en place y conteo de apertura" },
];

const primerNombre = (n: string) => n.trim().split(/\s+/)[0] || "";

/** «Hoy», «Ayer», «Últimos 7 días», «Antes» — like ChatGPT's history. */
function grupoDe(iso: string, hoy: Date): string {
  const d = new Date(iso);
  const dias = Math.floor((new Date(hoy.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (dias <= 0) return "Hoy";
  if (dias === 1) return "Ayer";
  if (dias < 7) return "Últimos 7 días";
  return "Antes";
}

export function AyudaScreen({
  persona,
  conversaciones: iniciales,
  inicial,
  fuentes,
}: {
  persona: string;
  conversaciones: ConversacionResumen[];
  inicial: { id: string | null; mensajes: MensajeChat[] };
  fuentes: Fuentes;
}) {
  const [convs, setConvs] = React.useState(iniciales);
  const [actual, setActual] = React.useState<string | null>(inicial.id);
  const [mensajes, setMensajes] = React.useState<MensajeChat[]>(inicial.mensajes);
  const [texto, setTexto] = React.useState("");
  const [enviando, setEnviando] = React.useState(false);
  const [panel, setPanel] = React.useState(false);
  const [lateral, setLateral] = React.useState(true);
  const abortRef = React.useRef<AbortController | null>(null);
  const finRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const pegadoAbajo = React.useRef(true);

  // The open chat lives in ?c= so a reload or a shared tablet comes back to it.
  const marcarUrl = (id: string | null) => {
    const url = id ? `/turno/ayuda?c=${id}` : "/turno/ayuda";
    window.history.replaceState(null, "", url);
  };

  React.useEffect(() => {
    if (pegadoAbajo.current) finRef.current?.scrollIntoView({ block: "end" });
  }, [mensajes]);

  React.useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [texto]);

  function nuevoChat() {
    abortRef.current?.abort();
    setActual(null);
    setMensajes([]);
    setTexto("");
    setPanel(false);
    marcarUrl(null);
    inputRef.current?.focus();
  }

  async function abrir(id: string) {
    if (id === actual) return setPanel(false);
    abortRef.current?.abort();
    setPanel(false);
    setActual(id);
    setMensajes([]);
    marcarUrl(id);
    pegadoAbajo.current = true;
    setMensajes(await cargarConversacion(id));
  }

  async function borrar(id: string) {
    if (!window.confirm("¿Borrar esta conversación?")) return;
    const r = await borrarConversacion(id);
    if (!r.ok) return toast("No se pudo borrar", "late");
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
        setMensajes((m) => m.map((x) => (x.id === tempBot.id ? { ...x, contenido: x.contenido || `⚠️ ${msg} Intenta otra vez.` } : x)));
      }
    } finally {
      setEnviando(false);
      abortRef.current = null;
      if (convId) {
        // Real ids (for 👍/👎) and the chat at the top of the list.
        const [ms, cs] = await Promise.all([cargarConversacion(convId), refrescarConversaciones([convId, ...convs.map((c) => c.id)])]).catch(() => [null, null] as const);
        if (ms && ms.length) setMensajes((cur) => (cur.some((x) => x.id === tempBot.id) ? ms : cur));
        if (cs) setConvs(cs);
      }
    }
  }

  async function calificar(m: MensajeChat, util: 1 | -1) {
    if (!actual || m.id.startsWith("a-")) return;
    const nuevo = m.util === util ? null : util;
    setMensajes((ms) => ms.map((x) => (x.id === m.id ? { ...x, util: nuevo } : x)));
    const r = await calificarRespuesta(actual, m.id, nuevo);
    if (!r.ok) toast("No se guardó la calificación", "late");
    else if (nuevo === -1) toast("Gracias. El administrador revisará esa respuesta.", "ok");
  }

  const hoy = new Date();
  const grupos: Array<[string, ConversacionResumen[]]> = [];
  for (const c of convs) {
    const g = grupoDe(c.updatedAt, hoy);
    const last = grupos[grupos.length - 1];
    if (last && last[0] === g) last[1].push(c);
    else grupos.push([g, [c]]);
  }
  const vacio = mensajes.length === 0;

  const historial = (
    <nav className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 p-3">
        <AppLogo size={32} href="/turno" />
        <span className="font-bold flex-1">Ayuda</span>
        <button type="button" onClick={() => setPanel(false)} className="md:hidden size-10 grid place-items-center rounded-full hover:bg-surface-2" aria-label="Cerrar">
          <X size={20} />
        </button>
        <button type="button" onClick={() => setLateral(false)} className="hidden md:grid size-10 place-items-center rounded-full hover:bg-surface-2" aria-label="Ocultar historial" title="Ocultar historial">
          <PanelLeftClose size={20} />
        </button>
      </div>
      <div className="px-3">
        <button type="button" onClick={nuevoChat} className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-surface-2 text-left font-semibold">
          <SquarePen size={18} /> Nuevo chat
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 mt-2">
        {convs.length === 0 ? <p className="text-muted text-sm px-3 py-2">Aquí quedan tus conversaciones.</p> : null}
        {grupos.map(([g, cs]) => (
          <div key={g} className="mt-3">
            <p className="text-xs font-semibold text-muted px-3 mb-1">{g}</p>
            {cs.map((c) => (
              <div key={c.id} className={cn("group flex items-center rounded-xl", c.id === actual ? "bg-surface-2" : "hover:bg-surface-2")}>
                <button type="button" onClick={() => void abrir(c.id)} className="flex-1 min-w-0 text-left px-3 py-2 text-sm truncate">
                  {c.titulo}
                </button>
                <button
                  type="button"
                  onClick={() => void borrar(c.id)}
                  className="size-9 grid place-items-center text-muted hover:text-text opacity-100 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100"
                  aria-label={`Borrar «${c.titulo}»`}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="border-t border-line p-3 flex items-center gap-3">
        <Avatar name={persona} size="sm" />
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate m-0">{persona}</p>
          <p className="text-xs text-muted m-0">Tus chats son solo tuyos</p>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex h-dvh bg-bg text-text overflow-hidden">
      {/* Sidebar: fixed column on tablet/desktop, drawer on phone. */}
      <aside className={cn("hidden w-72 shrink-0 border-r border-line bg-surface", lateral && "md:block")}>{historial}</aside>
      {panel ? (
        <div className="md:hidden fixed inset-0 z-40">
          <button type="button" aria-label="Cerrar" className="absolute inset-0 bg-black/40" onClick={() => setPanel(false)} />
          <aside className="absolute inset-y-0 left-0 w-[82%] max-w-80 bg-surface shadow-xl">{historial}</aside>
        </div>
      ) : null}

      <main className="flex-1 min-w-0 flex flex-col">
        <header className="flex items-center gap-1 px-2 h-14 shrink-0 border-b border-line bg-surface">
          <button type="button" onClick={() => setPanel(true)} className="md:hidden size-11 grid place-items-center rounded-full hover:bg-surface-2" aria-label="Conversaciones">
            <Menu size={22} />
          </button>
          {!lateral ? (
            <button type="button" onClick={() => setLateral(true)} className="hidden md:grid size-11 place-items-center rounded-full hover:bg-surface-2" aria-label="Mostrar historial">
              <Menu size={22} />
            </button>
          ) : null}
          <Link href="/turno" className="size-11 grid place-items-center rounded-full hover:bg-surface-2" aria-label="Volver al turno">
            <ArrowLeft size={22} />
          </Link>
          <p className="flex-1 min-w-0 truncate font-semibold px-1 m-0">{actual ? (convs.find((c) => c.id === actual)?.titulo ?? "Ayuda") : "Ayuda"}</p>
          <button type="button" onClick={nuevoChat} className="size-11 grid place-items-center rounded-full hover:bg-surface-2" aria-label="Nuevo chat" title="Nuevo chat">
            <SquarePen size={20} />
          </button>
        </header>

        <div
          className="flex-1 min-h-0 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            pegadoAbajo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {vacio ? (
            <div className="h-full flex flex-col items-center justify-center px-4 py-8 text-center">
              <AppLogo size={56} />
              <h1 className="text-2xl font-bold mt-4 mb-1">¿En qué te ayudo{primerNombre(persona) ? `, ${primerNombre(persona)}` : ""}?</h1>
              <p className="text-muted m-0 max-w-md">Pregunta cómo hacer algo: procedimientos, recetas o pasos en la tablet y el POS.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-6 w-full max-w-2xl">
                {SUGERENCIAS.map((s) => (
                  <button
                    key={s.titulo}
                    type="button"
                    onClick={() => void enviar(s.titulo)}
                    className="text-left rounded-2xl border border-line bg-surface px-4 py-3 hover:bg-surface-2"
                  >
                    <span className="block font-semibold text-sm">{s.titulo}</span>
                    <span className="block text-muted text-xs mt-0.5">{s.sub}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-6">
              {mensajes.map((m, i) =>
                m.rol === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-3xl bg-surface-2 px-4 py-2.5 whitespace-pre-wrap break-words">{m.contenido}</div>
                  </div>
                ) : (
                  <Respuesta
                    key={m.id}
                    m={m}
                    fuentes={fuentes}
                    escribiendo={enviando && i === mensajes.length - 1}
                    onCalificar={(u) => void calificar(m, u)}
                  />
                ),
              )}
              <div ref={finRef} />
            </div>
          )}
        </div>

        <div className="shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 bg-bg">
          <form
            className="max-w-3xl mx-auto flex items-end gap-2 rounded-3xl border border-line bg-surface px-3 py-2 shadow-sm focus-within:border-text/40 focus-within:shadow-md"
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
              placeholder="Pregunta lo que necesites…"
              aria-label="Tu pregunta"
              className="flex-1 resize-none bg-transparent outline-none focus-visible:outline-none py-2 px-1 text-base max-h-[200px]"
            />
            {enviando ? (
              <button type="button" onClick={() => abortRef.current?.abort()} className="size-10 shrink-0 grid place-items-center rounded-full bg-text text-bg" aria-label="Detener">
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button type="submit" disabled={!texto.trim()} className="size-10 shrink-0 grid place-items-center rounded-full bg-text text-bg disabled:opacity-30" aria-label="Enviar">
                <ArrowUp size={20} />
              </button>
            )}
          </form>
          <p className="text-center text-[11px] text-muted mt-1.5 mb-0">Responde con los procedimientos y recetas de PA&apos;YO. Si algo no cuadra, pregúntale al administrador.</p>
        </div>
      </main>
    </div>
  );
}

function Respuesta({
  m,
  fuentes,
  escribiendo,
  onCalificar,
}: {
  m: MensajeChat;
  fuentes: Fuentes;
  escribiendo: boolean;
  onCalificar: (u: 1 | -1) => void;
}) {
  const [copiado, setCopiado] = React.useState(false);
  const bloques = React.useMemo(() => parseMarkdown(m.contenido), [m.contenido]);
  const citas = escribiendo ? [] : codigosCitados(m.contenido).filter((c) => fuentes[c]);
  return (
    <div className="flex gap-3">
      <AppLogo size={28} className="mt-0.5 rounded-full self-start" />
      <div className="flex-1 min-w-0">
        {m.contenido ? (
          <div className="leading-relaxed break-words">
            {bloques.map((b, i) => (
              <BloqueVista key={i} b={b} />
            ))}
          </div>
        ) : (
          <span className="inline-flex gap-1 py-2" aria-label="Pensando">
            {[0, 1, 2].map((i) => (
              <span key={i} className="size-2 rounded-full bg-muted animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </span>
        )}
        {citas.length ? (
          <div className="flex flex-wrap gap-2 mt-3">
            {citas.map((c) => (
              <a
                key={c}
                href={urlProcedimiento(fuentes[c].driveId)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs hover:bg-surface-2 no-underline text-text"
              >
                <FileText size={13} /> {c} · {fuentes[c].titulo}
              </a>
            ))}
          </div>
        ) : null}
        {!escribiendo && m.contenido ? (
          <div className="flex gap-1 mt-2 text-muted">
            <AccionMini
              label={copiado ? "Copiado" : "Copiar"}
              onClick={() => {
                void navigator.clipboard?.writeText(m.contenido).then(() => {
                  setCopiado(true);
                  setTimeout(() => setCopiado(false), 1500);
                });
              }}
            >
              {copiado ? <Check size={16} /> : <Copy size={16} />}
            </AccionMini>
            {!m.id.startsWith("a-") ? (
              <>
                <AccionMini label="Me sirvió" activo={m.util === 1} onClick={() => onCalificar(1)}>
                  <ThumbsUp size={16} />
                </AccionMini>
                <AccionMini label="No me sirvió" activo={m.util === -1} onClick={() => onCalificar(-1)}>
                  <ThumbsDown size={16} />
                </AccionMini>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AccionMini({ label, activo, onClick, children }: { label: string; activo?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={activo}
      className={cn("size-9 grid place-items-center rounded-lg hover:bg-surface-2 hover:text-text", activo && "text-text bg-surface-2")}
    >
      {children}
    </button>
  );
}

export function BloqueVista({ b }: { b: Bloque }) {
  switch (b.t) {
    case "p":
      return <p className="my-2 first:mt-0 last:mb-0">{inlines(b.inl)}</p>;
    case "h":
      return <p className="font-bold mt-4 mb-1 first:mt-0">{inlines(b.inl)}</p>;
    case "ol":
      return (
        <ol start={b.start} className="list-decimal pl-6 my-2 space-y-1.5">
          {b.items.map((it, i) => (
            <li key={i} className="pl-1">
              {inlines(it)}
            </li>
          ))}
        </ol>
      );
    case "ul":
      return (
        <ul className="list-disc pl-6 my-2 space-y-1">
          {b.items.map((it, i) => (
            <li key={i} className="pl-1">
              {inlines(it)}
            </li>
          ))}
        </ul>
      );
  }
}

function inlines(xs: Inline[]): React.ReactNode {
  return xs.map((x, i) => {
    switch (x.t) {
      case "b":
        return <strong key={i}>{x.v}</strong>;
      case "i":
        return <em key={i}>{x.v}</em>;
      case "code":
        return (
          <code key={i} className="rounded bg-surface-2 px-1 py-0.5 text-[0.9em]">
            {x.v}
          </code>
        );
      case "cita":
        return (
          <span key={i} className="inline-block rounded-md bg-surface-2 px-1.5 text-xs font-semibold align-middle">
            {x.v}
          </span>
        );
      default:
        return <React.Fragment key={i}>{x.v}</React.Fragment>;
    }
  });
}
