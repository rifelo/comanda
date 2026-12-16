"use client";

import { VistaAviso } from "../_components/vista-aviso";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Keypad, Pill, Sheet, toast } from "@/components/ui";
import { TabBar } from "@/components/ui/tab-bar";
import { EQUIPO_TABS, type NavItem } from "@/lib/nav/items";
import type { FilaEquipo } from "@/lib/turno/llegada";
import { LoginClock } from "@/app/login/clock";
import { empezarTurno, irALaOperacion, terminarTurno, type Pregunta, type Resultado } from "./actions";

type Persona = { id: string; name: string; initials: string };
type Pedido =
  | { tipo: "empezar"; fila: FilaEquipo }
  | { tipo: "terminar"; fila: FilaEquipo }
  | { tipo: "entrar"; persona: Persona };

const hm = (s: string) => s.replace(/^0(\d)/, "$1");
const primero = (n: string | null | undefined) => (n ?? "").trim().split(/\s+/)[0] || "—";
const iniciales = (n: string) => {
  const p = n.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[1]?.[0] ?? p[0]?.[1] ?? "")).toUpperCase() || "··";
};

/**
 * The shop tablet's «Turnos» (canvas-free, same tokens as the team app):
 * today's people, each starting and ending their own turno with the 4
 * numbers Payo shows on their phone. A full-page navigation follows a good
 * code that changes who is on the tablet.
 */
export function TurnosTablet({
  sede,
  tz,
  ahora,
  filas,
  equipo,
  enTablet,
  operacion,
  next,
  error,
  vista,
}: {
  sede: string;
  tz: string;
  ahora: string;
  filas: FilaEquipo[];
  equipo: Persona[];
  enTablet: string | null;
  /** The main turno running now and who opened it: a tab enters as them, no code. */
  operacion: { turno: string; persona: string } | null;
  next?: string;
  error: string | null;
  /** The owner's «Ver como la tablet». */
  vista?: boolean;
}) {
  const router = useRouter();
  const [pedido, setPedido] = React.useState<Pedido | null>(null);
  const [elegir, setElegir] = React.useState(false);
  const [codigo, setCodigo] = React.useState("");
  const [fallo, setFallo] = React.useState<string | null>(null);
  const [enviando, setEnviando] = React.useState(false);
  /** «¿Cubres el turno …?» — asked before the code is spent; the same code answers it. */
  const [pregunta, setPregunta] = React.useState<(Pregunta & { profileId: string; codigo: string; nombre: string }) | null>(null);

  // Someone else may start or end on another screen (the POS): keep the list fresh.
  React.useEffect(() => {
    const id = window.setInterval(() => router.refresh(), 60_000);
    return () => window.clearInterval(id);
  }, [router]);

  const [yendo, setYendo] = React.useState(false);
  /** Where a tab tapped with no turno open goes once someone enters with their code. */
  const [destino, setDestino] = React.useState<string | null>(null);
  /** A tab from «Turnos»: the tablet enters the operation (as whoever is on it, or the main turno's opener), else asks for a code. */
  async function operar(it: NavItem, e: React.MouseEvent<HTMLAnchorElement>) {
    if (it.id === "turnos") {
      e.preventDefault();
      return;
    }
    if (enTablet) return; // someone is signed in: a plain link
    e.preventDefault();
    if (yendo) return;
    setYendo(true);
    const r = await irALaOperacion(it.href);
    if (r.ok && r.ir) {
      window.location.assign(r.ir);
      return;
    }
    setYendo(false);
    if (!r.ok && "codigo" in r) {
      setDestino(it.href);
      toast(r.error, "late", 4000);
      setElegir(true);
    } else if (!r.ok) toast(r.error, "late", 5000);
  }

  function abrir(p: Pedido) {
    setElegir(false);
    setPedido(p);
    setCodigo("");
    setFallo(null);
  }

  async function enviar(valor: string) {
    if (!pedido || enviando) return;
    setEnviando(true);
    setFallo(null);
    let r: Resultado;
    const profileId = pedido.tipo === "entrar" ? pedido.persona.id : (pedido.fila.personaId as string);
    if (pedido.tipo === "terminar") r = await terminarTurno({ profileId, codigo: valor, instanceId: pedido.fila.instanceId, presencia: !!pedido.fila.presencia });
    // «Empezar» from a row or from «¿No estás en el horario?»: the server decides (turno, cover or extra).
    else r = await empezarTurno({ profileId, codigo: valor, next: destino ?? next });
    setEnviando(false);
    if (!r.ok && "pregunta" in r) {
      setPedido(null);
      setPregunta({ ...r.pregunta, profileId, codigo: valor, nombre: pedido.tipo === "entrar" ? primero(pedido.persona.name) : primero(pedido.fila.persona) });
      return;
    }
    terminar(r);
  }

  function terminar(r: Resultado) {
    if (!r.ok) {
      setFallo(r.error);
      setCodigo("");
      return;
    }
    setPedido(null);
    setPregunta(null);
    toast(r.mensaje, r.aviso ? "late" : "ok", r.aviso ? 9000 : 6000);
    // A full navigation: the tablet may now be in this person's name.
    if (r.ir) window.location.assign(r.ir);
    else router.refresh();
  }

  async function responder(cubre: boolean) {
    if (!pregunta || enviando) return;
    setEnviando(true);
    const r = await empezarTurno({ profileId: pregunta.profileId, codigo: pregunta.codigo, next: destino ?? next, ...(cubre ? { cubrir: pregunta.instanceId } : { extra: true }) });
    setEnviando(false);
    if (!r.ok) {
      setPregunta(null);
      toast(r.error, "late", 6000);
      return;
    }
    terminar(r);
  }

  function tecla(k: string) {
    if (enviando) return;
    const v = k === "⌫" ? codigo.slice(0, -1) : (codigo + k).replace(/\D/g, "").slice(0, 4);
    setCodigo(v);
    if (v.length === 4) void enviar(v);
  }

  const conPersona = filas.filter((f) => f.personaId);
  const sinPersona = filas.filter((f) => !f.personaId);
  const nombre = pedido ? (pedido.tipo === "entrar" ? primero(pedido.persona.name) : primero(pedido.fila.persona)) : "";
  const titulo = !pedido
    ? ""
    : pedido.tipo === "empezar"
      ? `${nombre}, empieza tu turno`
      : pedido.tipo === "terminar"
        ? `${nombre}, termina tu turno`
        : `${nombre}, empieza aquí`;

  return (
    <main className="h-dvh bg-bg text-text flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-5 flex flex-col gap-4">
        {vista ? <VistaAviso /> : null}
        <header className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
          <img src="/brand/payo-mark.svg" alt="" className="size-12 shrink-0" />
          <div className="flex-1 min-w-0">
            <h1 className="m-0 font-slab text-[28px] leading-[34px]">Turnos de hoy</h1>
            <p className="m-0 text-[15px] text-muted truncate">{sede} · con el código de Payo de tu celular</p>
          </div>
          <span className="font-slab text-[28px] tabular-nums">
            <LoginClock tz={tz} serverNow={ahora} />
          </span>
        </header>

        {error ? (
          <p role="alert" className="m-0 rounded-2xl bg-late-soft text-late px-4 py-3 text-[15px]">
            {error}
          </p>
        ) : null}

        <p className="m-0 text-[15px] text-muted">
          {yendo
            ? "Entrando…"
            : enTablet
              ? `La tablet está con ${enTablet}. Usa el menú de abajo para ir a Hoy, Tareas, Caja, Inventario, Pedidos o POS.`
              : operacion
                ? `${operacion.turno} de ${operacion.persona} · usa el menú de abajo para trabajar.`
                : "No hay turno abierto: empieza tu turno con tu código."}
        </p>

        <Card>
          {conPersona.length === 0 ? (
            <p className="m-0 py-3 text-[16px] text-muted">Hoy no hay nadie en el horario. Entra abajo con tu código.</p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col divide-y divide-line">
              {conPersona.map((f) => (
                <Fila key={f.instanceId} f={f} onEmpezar={() => abrir({ tipo: "empezar", fila: f })} onTerminar={() => abrir({ tipo: "terminar", fila: f })} />
              ))}
            </ul>
          )}
          {sinPersona.length ? (
            <p className="m-0 pt-3 text-[13px] text-muted">Sin persona: {sinPersona.map((f) => `${f.turno} ${hm(f.inicio)}`).join(" · ")}</p>
          ) : null}
        </Card>

        <button type="button" onClick={() => setElegir(true)} className="self-center min-h-11 px-4 text-[15px] font-semibold underline underline-offset-4 text-muted">
          ¿No estás en el horario de hoy? Empieza aquí con tu código
        </button>
      </div>

      </div>
      {/* The same menu as every tablet screen: a tab enters the operation (see operar). */}
      <TabBar items={EQUIPO_TABS} current="turnos" onSelect={(it, e) => void operar(it, e)} />
      <Sheet open={elegir} onClose={() => setElegir(false)} side="center" title="¿Quién eres?">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          {equipo.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => abrir({ tipo: "entrar", persona: p })}
              className="min-h-14 flex items-center gap-2.5 rounded-2xl border border-line px-3 text-left active:bg-surface-2"
            >
              <span className="size-9 shrink-0 grid place-items-center rounded-full bg-brand-soft font-semibold text-[14px]">{p.initials}</span>
              <span className="text-[15px] font-semibold truncate">{p.name}</span>
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={!!pedido} onClose={() => setPedido(null)} side="center" title={titulo}>
        <div className="flex flex-col gap-4">
          <p className="m-0 text-[15px]">
            Escribe los 4 números que te muestra Payo en tu celular
            {pedido && pedido.tipo !== "entrar" && !pedido.fila.presencia ? ` (${pedido.fila.turno} ${pedido.fila.horario})` : ""}.
          </p>
          <p
            className="m-0 text-center tabular-nums text-[40px] leading-[48px] tracking-[0.4em]"
            style={{ fontFamily: "var(--font-slab), 'Arial Black', sans-serif" }}
            aria-live="polite"
            aria-label={`${codigo.length} de 4 números`}
          >
            {codigo.padEnd(4, "·")}
          </p>
          {fallo ? (
            <p role="alert" className="m-0 text-[14px] text-late">
              {fallo}
            </p>
          ) : null}
          <Keypad keys={["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"]} onKey={(k) => k && tecla(k)} />
          {enviando ? <p className="m-0 text-center text-[14px] text-muted">Revisando…</p> : null}
        </div>
      </Sheet>
      <Sheet open={!!pregunta} onClose={() => setPregunta(null)} side="center" title={pregunta ? `${pregunta.nombre}, ¿cubres el ${pregunta.turno}?` : ""}>
        {pregunta ? (
          <div className="flex flex-col gap-4">
            <p className="m-0 text-[16px]">
              El turno {pregunta.turno} ({pregunta.horario}) no tiene a nadie ahora. Si lo cubres, queda a tu nombre y se te paga como turno.
            </p>
            <Button size="lg" block onClick={() => void responder(true)} loading={enviando}>
              Sí, lo cubro
            </Button>
            <Button size="lg" block variant="ghost" onClick={() => void responder(false)} disabled={enviando}>
              No, solo vengo a ayudar (horas extra)
            </Button>
          </div>
        ) : null}
      </Sheet>
    </main>
  );
}

function Fila({ f, onEmpezar, onTerminar }: { f: FilaEquipo; onEmpezar: () => void; onTerminar: () => void }) {
  let estado: React.ReactNode;
  let accion: React.ReactNode = null;
  if (f.presencia) {
    estado = <span className="text-ok font-semibold">En el local · llegó {f.llego ? hm(f.llego) : ""}</span>;
    accion = (
      <Button variant="strong" size="md" onClick={onTerminar}>
        Terminar
      </Button>
    );
  } else if (f.cerrado) {
    estado = <Pill tone="ok">Terminó{f.entrego ? ` a las ${hm(f.entrego)}` : ""}</Pill>;
  } else if (f.abierto) {
    estado = <span className="text-ok font-semibold">Trabajando{f.llego ? ` · llegó ${hm(f.llego)}` : ""}</span>;
    accion = (
      <Button variant="strong" size="md" onClick={onTerminar}>
        Terminar turno
      </Button>
    );
  } else {
    estado = f.llego ? (
      <span>Llegó {hm(f.llego)} · falta abrir el turno</span>
    ) : (
      <span className="text-muted">Por llegar · empieza {hm(f.inicio)}</span>
    );
    accion = (
      <Button variant="primary" size="md" onClick={onEmpezar}>
        Empezar turno
      </Button>
    );
  }
  return (
    <li className="py-3 flex items-center gap-3">
      <span className="size-12 shrink-0 grid place-items-center rounded-full bg-brand-soft font-semibold text-[16px]">{iniciales(f.persona ?? "")}</span>
      <div className="flex-1 min-w-0">
        <p className="m-0 text-[18px] font-semibold truncate">{primero(f.persona)}</p>
        <p className="m-0 text-[14px] text-muted truncate">
          {f.presencia ? (f.presencia.extra ? "Sin turno · horas extra" : "Sin turno") : `${f.turno} · ${hm(f.inicio)}–${hm(f.fin)}`}
        </p>
        <div className="mt-1 text-[14px]">{estado}</div>
      </div>
      {accion}
    </li>
  );
}
