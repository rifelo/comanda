"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, EmptyState, Pill, Segmented, toast } from "@/components/ui";
import { deEstados, porSeccion } from "@/lib/jornada/agrupar";
import { NOMBRE_ESTADO, SIGUIENTE, minutos, tareaDelMomento, tareaVencida } from "@/lib/jornada/estado";
import type { ItemTarea } from "@/lib/turno/hoy";
import type { LocalBoard } from "@/lib/turno/server";
import type { EstadoLocal, EstadoTarea, TemplateTask } from "@/lib/types";
import { avanzarLocalAs } from "../actions";
import { TareaRow, useTareas, type PresenteLite } from "./tareas";

const hm = (s: string | null | undefined) => (s ? s.slice(0, 5).replace(/^0(\d)/, "$1") : "");
const hora12 = (s: string | null | undefined) => {
  if (!s) return "";
  const [h, m] = s.slice(0, 5).split(":").map(Number);
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")}${h >= 12 ? " p. m." : " a. m."}`;
};

function item(t: TemplateTask, local: LocalBoard, now: string): ItemTarea {
  const done = !!local.shift.completions[t.id];
  const tarde = !done && tareaVencida(t, local.estado, now, local.ventanas);
  return {
    kind: "tarea",
    id: t.id,
    task: t,
    estado: done ? "hecha" : tarde ? "atrasada" : "pendiente",
    tarde: tarde && t.due_time ? Math.max(0, minutos(now) - minutos(t.due_time)) : 0,
  };
}

const TOAST_ESTADO: Partial<Record<EstadoLocal, string>> = {
  abierto: "Abierto al público.",
  ultimo_pedido: "Último pedido: ya puedes ir limpiando lo que no se usa.",
  cierre: "Cierre: apagar, lavar, arqueo y seguridad.",
  cerrado: "Local cerrado por hoy.",
};

/**
 * The local's state (Alistamiento, Abierto…), since when, whether the clock
 * moved it, the «cambio de turno» window, who is in the local, and the
 * button to the next state.
 */
export function EstadoLocalBar({ local, presentes }: { local: LocalBoard; presentes: readonly PresenteLite[] }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const e = local.estado;
  const sig = SIGUIENTE[e.estado];
  async function avanzar(a: EstadoLocal) {
    if (busy) return;
    if (a === "cierre" && !window.confirm("¿Empezar el cierre del local?")) return;
    if (a === "cerrado") {
      // Pending closing tasks: a warning, never a block.
      const faltan = local.shift.tasks.filter((t) => (t.estado === "cierre" || t.estado === "ultimo_pedido") && !local.shift.completions[t.id]).length;
      const msg = faltan ? `Faltan ${faltan === 1 ? "1 tarea" : `${faltan} tareas`} de cierre. ¿Cerrar el local igual?` : "¿Cerrar el local por hoy?";
      if (!window.confirm(msg)) return;
    }
    setBusy(true);
    const r = await avanzarLocalAs({ a });
    setBusy(false);
    if (!r.ok) toast(r.error, "late", 4500);
    else if (r.aviso) toast(r.aviso, "late", 8000);
    else toast(TOAST_ESTADO[a] ?? "Listo.", "ok", 4000);
    router.refresh();
  }
  const tono = e.estado === "abierto" ? "ok" : e.estado === "cerrado" ? "neutral" : "brand";
  return (
    <Card className="!gap-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Pill tone={tono}>{local.cambio ? `${NOMBRE_ESTADO.abierto} · ${NOMBRE_ESTADO.cambio_turno}` : NOMBRE_ESTADO[e.estado]}</Pill>
        <span className="text-[15px] text-muted flex-1 min-w-0">
          {e.terminado
            ? `Se cerró a las ${hm(e.desde)}`
            : e.desde
              ? `Desde las ${hm(e.desde)}${e.auto ? " (por la hora)" : ""}`
              : e.estado === "cerrado"
                ? "Nadie ha empezado turno"
                : ""}
          {local.cambio ? ` · cambio de turno hasta ${hm(local.cambio.hasta)}` : ""}
        </span>
        {sig && !e.terminado ? (
          <Button size="md" variant={sig.a === "cierre" ? "strong" : "primary"} onClick={() => void avanzar(sig.a)} loading={busy}>
            {sig.boton}
          </Button>
        ) : null}
      </div>
      {presentes.length ? (
        <p className="m-0 text-[14px]">
          <span className="text-muted">En el local: </span>
          <span className="font-semibold">{presentes.map((p) => p.nombre).join(" · ")}</span>
        </p>
      ) : (
        <Banner tone="late">Nadie ha empezado turno. Para marcar tareas, empieza tu turno en «Turnos» con el código de Payo.</Banner>
      )}
    </Card>
  );
}

/** One section's tasks inside a card. */
function Seccion({
  nombre,
  items,
  local,
  tz,
  toggle,
  busyId,
  soloPendientes,
}: {
  nombre: string;
  items: ItemTarea[];
  local: LocalBoard;
  tz: string;
  toggle: (i: ItemTarea) => void;
  busyId: string | null;
  soloPendientes: boolean;
}) {
  const hechas = items.filter((i) => i.estado === "hecha").length;
  const ver = soloPendientes ? items.filter((i) => i.estado !== "hecha") : items;
  return (
    <Card className="!gap-0 !py-2 !px-4 sm:!px-6" aria-label={nombre}>
      <div className="flex items-baseline gap-3 pt-2 pb-1">
        <h3 className="m-0 flex-1 text-[17px] font-semibold">{nombre}</h3>
        <span className="text-[14px] text-muted tabular-nums">
          {hechas} de {items.length}
        </span>
      </div>
      {ver.length ? (
        ver.map((it) => <TareaRow key={it.id} item={it} shift={local.shift} tz={tz} onToggle={toggle} busy={busyId === it.id} />)
      ) : (
        <p className="m-0 py-3 text-[15px] text-muted">Todo hecho en {nombre.toLowerCase()}.</p>
      )}
    </Card>
  );
}

/**
 * «Ahora» on Hoy: the local's tasks of the current state (and the cambio de
 * turno ones inside the window), plus anything late from before, by section.
 */
export function LocalAhora({
  local,
  presentes,
  tz,
  restaurantId,
  now,
  verTodasHref,
}: {
  local: LocalBoard;
  presentes: readonly PresenteLite[];
  tz: string;
  restaurantId: string;
  now: string;
  verTodasHref: string;
}) {
  const { toggle, busyId, camera } = useTareas(local.shift, restaurantId, presentes);
  const tasks = local.shift.tasks.filter((t) => {
    const done = !!local.shift.completions[t.id];
    return tareaDelMomento(t, local.estado, local.cambio) || (!done && tareaVencida(t, local.estado, now, local.ventanas));
  });
  const grupos = porSeccion(tasks, local.secciones).map((g) => ({ ...g, items: g.tasks.map((t) => item(t, local, now)) }));
  const pendientes = grupos.reduce((n, g) => n + g.items.filter((i) => i.estado !== "hecha").length, 0);
  return (
    <div className="flex flex-col gap-3">
      <EstadoLocalBar local={local} presentes={presentes} />
      {local.estado.estado === "cerrado" && !local.estado.terminado ? null : grupos.length === 0 || pendientes === 0 ? (
        <Card>
          <EmptyState
            title={local.estado.terminado ? "El local cerró por hoy" : `Nada pendiente en ${NOMBRE_ESTADO[local.estado.estado].toLowerCase()}`}
            text={local.estado.terminado ? "" : "Las tareas del siguiente momento aparecen solas cuando cambia el estado del local."}
          />
          <div className="flex justify-end">
            <Button href={verTodasHref} variant="ghost">
              Ver todas las tareas
            </Button>
          </div>
        </Card>
      ) : (
        grupos
          .filter((g) => g.items.some((i) => i.estado !== "hecha"))
          .map((g) => <Seccion key={g.key} nombre={g.nombre} items={g.items} local={local} tz={tz} toggle={toggle} busyId={busyId} soloPendientes />)
      )}
      {camera}
    </div>
  );
}

const MOMENTOS: EstadoTarea[] = ["alistamiento", "abierto", "cambio_turno", "ultimo_pedido", "cierre"];

/** «Tareas»: every moment of the day, the current one first selected, by section. */
export function LocalLista({ local, presentes, tz, restaurantId, now }: { local: LocalBoard; presentes: readonly PresenteLite[]; tz: string; restaurantId: string; now: string }) {
  const { toggle, busyId, camera } = useTareas(local.shift, restaurantId, presentes);
  const momentos = MOMENTOS.filter((m) => m !== "cambio_turno" || local.ventanas.length > 0);
  const actual: EstadoTarea = local.cambio ? "cambio_turno" : local.estado.estado === "cerrado" ? "alistamiento" : local.estado.estado;
  const [ver, setVer] = React.useState<EstadoTarea>(momentos.includes(actual) ? actual : "alistamiento");
  const cuenta = (m: EstadoTarea) => deEstados(local.shift.tasks, [m]).filter((t) => !local.shift.completions[t.id]).length;
  const grupos = porSeccion(deEstados(local.shift.tasks, [ver]), local.secciones).map((g) => ({ ...g, items: g.tasks.map((t) => item(t, local, now)) }));
  const ventana = local.ventanas[0];
  return (
    <div className="flex flex-col gap-3">
      <EstadoLocalBar local={local} presentes={presentes} />
      <Segmented
        label="Momento del día"
        value={ver}
        onChange={setVer}
        options={momentos.map((m) => ({
          value: m,
          label: m === "cambio_turno" && ventana ? `${NOMBRE_ESTADO[m]} ${hm(ventana.desde)}` : NOMBRE_ESTADO[m],
          count: cuenta(m),
        }))}
      />
      {ver === "cambio_turno" && ventana ? (
        <p className="m-0 text-[14px] text-muted">
          De {hora12(ventana.desde)} a {hora12(ventana.hasta)}, cuando se empalman los turnos.
        </p>
      ) : null}
      {grupos.length ? (
        grupos.map((g) => <Seccion key={g.key} nombre={g.nombre} items={g.items} local={local} tz={tz} toggle={toggle} busyId={busyId} soloPendientes={false} />)
      ) : (
        <Card>
          <EmptyState title={`No hay tareas en ${NOMBRE_ESTADO[ver].toLowerCase()}`} text="El administrador las agrega en Equipo › Tareas del local." />
        </Card>
      )}
      {camera}
    </div>
  );
}
