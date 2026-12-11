"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, EmptyState, toast } from "@/components/ui";
import type { CajaEstado } from "@/lib/caja/estado";
import type { Bloque, ItemTarea } from "@/lib/turno/hoy";
import type { TurnoShift } from "@/lib/turno/server";
import type { TemplateTask } from "@/lib/types";
import { abrirTurnoAs, completeTaskAs } from "../actions";
import { CajaApp } from "../caja/_components/caja-app";
import { TareaRow, useTareas } from "../_components/tareas";
import type { ConteoApertura } from "../inventario/verificar/plan";

const itemDe = (t: TemplateTask, shift: TurnoShift): ItemTarea => ({ kind: "tarea", id: t.id, task: t, estado: shift.completions[t.id] ? "hecha" : "pendiente", tarde: 0 });
type PresenteLite = { profileId: string; nombre: string };

export function AbrirStep({
  paso,
  titulo,
  shift,
  tareasShift,
  presentes,
  por,
  tz,
  restaurantId,
  bloque,
  abrirTask,
  pendientesApertura,
  estado,
  conteo,
  conteoHref,
  actor,
  next,
  hoyHref,
}: {
  paso: string;
  titulo: string;
  shift: TurnoShift;
  /** Where the opening tasks live: the local's list (mig 0115) or the turno itself. */
  tareasShift: TurnoShift;
  presentes: readonly PresenteLite[];
  /** Who ticks «Abrir al público» on the local's list (the person opening). */
  por: string | null;
  tz: string;
  restaurantId: string;
  bloque: Bloque<TemplateTask> | null;
  abrirTask: TemplateTask | null;
  pendientesApertura: number;
  estado: CajaEstado | null;
  conteo: ConteoApertura;
  conteoHref: string;
  actor: { name: string; isAdmin: boolean };
  next: { href: string; label: string } | null;
  hoyHref: string;
}) {
  const router = useRouter();
  const { toggle, busyId, camera } = useTareas(tareasShift, restaurantId, presentes);
  const [busy, setBusy] = React.useState(false);

  if (paso === "base") {
    if (estado?.porValidar) {
      return (
        <div className="flex-1 min-h-[560px] flex flex-col rounded-card border border-line overflow-hidden bg-bg">
          <CajaApp estado={estado} tz={tz} actor={actor} flow={{ doneHref: next?.href ?? hoyHref, cancelHref: next?.href ?? hoyHref, doneLabel: next?.label ?? "Listo" }} />
        </div>
      );
    }
    const prev = estado?.base.cierre ?? null;
    return (
      <Card className="flex-1">
        <h2 className="ui-h1 m-0">Validar la base</h2>
        <EmptyState
          title={prev?.base_validada_at ? "La base ya está validada" : "No hay base por validar"}
          text={prev?.base_validada_at ? `La validó ${prev.base_validada_by_name?.split(" ")[0] ?? "alguien"} antes de abrir.` : "No hay un cierre anterior con base pendiente. Si abriste con otra base, corrígela en Caja."}
        />
        <div className="flex-1" />
        <div className="flex justify-end">{next ? <Button href={next.href}>{next.label}</Button> : null}</div>
      </Card>
    );
  }

  if (paso === "conteo") {
    const listo = conteo.pendientes === 0;
    return (
      <Card className="flex-1">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="ui-h1 m-0 flex-1">Contar inventario</h2>
          <span className="ui-sub text-[15px]">{listo ? (conteo.hechas ? `${conteo.hechas} contados` : "") : `Faltan ${conteo.pendientes}`}</span>
        </div>
        {listo ? (
          <EmptyState
            title={conteo.hechas ? "El inventario de hoy ya está contado" : "Hoy no hay nada que contar"}
            text={conteo.hechas ? "Lo que no cuadró le llega al administrador para una segunda revisión." : "El control de inventario no pidió conteos para hoy."}
          />
        ) : (
          <>
            <p className="ui-sub m-0">
              Antes de abrir, cuenta los insumos que pidió el control de inventario. Es a ciegas: escribe lo que ves, sin mirar el sistema. No se puede abrir al público hasta terminar.
            </p>
            <ul className="m-0 pl-5 text-[15px] leading-7">
              {conteo.nombres.map((n) => (
                <li key={n}>{n}</li>
              ))}
              {conteo.pendientes > conteo.nombres.length ? <li className="text-muted">y {conteo.pendientes - conteo.nombres.length} más</li> : null}
            </ul>
          </>
        )}
        <div className="flex-1" />
        <div className="flex justify-end gap-2 pt-3.5">
          {listo ? (
            next ? <Button href={next.href}>{next.label}</Button> : null
          ) : (
            <Button href={conteoHref} size="lg">
              {conteo.hechas ? "Seguir contando" : "Empezar a contar"}
            </Button>
          )}
        </div>
      </Card>
    );
  }

  if (bloque) {
    const hechas = bloque.tasks.filter((t) => !!tareasShift.completions[t.id]).length;
    const listo = hechas === bloque.tasks.length;
    return (
      <Card className="flex-1 !gap-0">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 pb-2">
          <h2 className="ui-h1 m-0 flex-1">{titulo}</h2>
          <span className="ui-sub text-[15px]">
            {hechas} de {bloque.tasks.length}
          </span>
        </div>
        {bloque.tasks.map((t) => (
          <TareaRow key={t.id} item={itemDe(t, tareasShift)} shift={tareasShift} tz={tz} onToggle={toggle} busy={busyId === t.id} />
        ))}
        <div className="flex-1" />
        <div className="flex justify-end pt-3.5">
          {next ? (
            <Button href={next.href} variant={listo ? "primary" : "ghost"}>
              {listo ? next.label : `${next.label} (faltan ${bloque.tasks.length - hechas})`}
            </Button>
          ) : null}
        </div>
        {camera}
      </Card>
    );
  }

  // «Abrir al público»
  const abrirHecha = abrirTask ? !!tareasShift.completions[abrirTask.id] : true;
  const necesitaFoto = !!abrirTask && abrirTask.requires_photo && !abrirHecha;
  const faltaConteo = conteo.pendientes > 0;
  async function abrir() {
    if (busy) return;
    setBusy(true);
    try {
      if (abrirTask && !abrirHecha) {
        const r = await completeTaskAs({ shift_instance_id: tareasShift.instance.id, template_task_id: abrirTask.id, ...(por ? { por } : {}) });
        if (!r.ok) throw new Error(r.error);
      }
      const r = await abrirTurnoAs({ shift_instance_id: shift.instance.id });
      if (!r.ok) throw new Error(r.error);
      toast("Turno abierto. ¡Buen turno!", "ok");
      router.push(hoyHref);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Sin conexión. Intenta otra vez.", "late", 4500);
      setBusy(false);
    }
  }
  return (
    <Card className="flex-1">
      <h2 className="ui-h1 m-0">Abrir al público</h2>
      {faltaConteo ? (
        <Banner tone="late">
          Falta contar {conteo.pendientes === 1 ? "1 insumo" : `${conteo.pendientes} insumos`} del inventario. Termina el conteo para poder abrir.
        </Banner>
      ) : null}
      {pendientesApertura > 0 ? (
        <Banner tone="brand">
          Quedan {pendientesApertura} {pendientesApertura === 1 ? "tarea" : "tareas"} de apertura sin marcar. Puedes abrir igual; quedan en Tareas.
        </Banner>
      ) : null}
      {abrirTask ? (
        <div>
          <TareaRow item={itemDe(abrirTask, tareasShift)} shift={tareasShift} tz={tz} onToggle={toggle} busy={busyId === abrirTask.id} />
        </div>
      ) : (
        <p className="ui-sub m-0">Cuando todo esté listo, abre las puertas.</p>
      )}
      <div className="flex-1" />
      {faltaConteo ? (
        <Button size="lg" block href={conteoHref}>
          Contar inventario (faltan {conteo.pendientes})
        </Button>
      ) : (
        <Button size="lg" block onClick={() => void abrir()} loading={busy} disabled={necesitaFoto}>
          {necesitaFoto ? "Toma la foto para abrir" : "Abrir al público"}
        </Button>
      )}
      {camera}
    </Card>
  );
}
