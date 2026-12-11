"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button, Check, Pill, Row, Sheet, toast } from "@/components/ui";
import { PhotoCapture } from "@/components/photo-capture";
import { hhmm, type ItemTarea } from "@/lib/turno/hoy";
import { splitSteps } from "@/lib/turno/steps";
import { formatDuration } from "@/lib/turno/blocks";
import type { TurnoShift } from "@/lib/turno/server";
import type { TemplateTask } from "@/lib/types";
import { completeTaskAs, setAdHocDoneAs, uncompleteTaskAs, uploadTurnoPhoto } from "../actions";
import { horaDe } from "./time";
import { VINCULOS, esVinculo } from "@/lib/turno/vinculo-info";

type Result = { ok: true } | { ok: false; error: string };
/** Someone in the local now (lib/turno/presencia). */
export type PresenteLite = { profileId: string; nombre: string };

const ULTIMO = "comanda:turno:ultimo-quien";
const ultimoQuien = () => {
  try {
    return window.localStorage.getItem(ULTIMO);
  } catch {
    return null;
  }
};

/**
 * Ticking tasks from any team screen: check / uncheck, photo tasks open the
 * camera first, inmediatas flip their status. Every write refreshes the
 * server data; `busyId` drives the spinner on the row being saved.
 */
export function useTareas(shift: TurnoShift | null, restaurantId: string, presentes?: readonly PresenteLite[]) {
  const router = useRouter();
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [photoFor, setPhotoFor] = React.useState<TemplateTask | null>(null);
  // The local's tasks are signed by someone in the local: «¿Quién la hizo?».
  const esLocal = shift?.template.tipo === "local";
  const [quienPara, setQuienPara] = React.useState<TemplateTask | null>(null);
  const [por, setPor] = React.useState<string | null>(null);

  const run = React.useCallback(
    async (id: string, fn: () => Promise<Result>) => {
      setBusyId(id);
      const r = await fn().catch(() => ({ ok: false as const, error: "Sin conexión. Intenta otra vez." }));
      setBusyId(null);
      if (!r.ok) toast(r.error, "late", 4500);
      router.refresh();
      return r.ok;
    },
    [router],
  );

  const toggle = React.useCallback(
    (item: ItemTarea) => {
      if (!shift || shift.instance.status === "closed") return;
      const sid = shift.instance.id;
      if (item.kind === "inmediata") {
        void run(item.id, () => setAdHocDoneAs({ shift_instance_id: sid, id: item.id, done: item.estado !== "hecha" }));
        return;
      }
      const done = item.estado === "hecha";
      const vinculo = esVinculo(item.task.vinculo) ? VINCULOS[item.task.vinculo] : null;
      if (vinculo) {
        // Never ticked by hand: it opens the work that completes it.
        if (done) toast(vinculo.ayuda.split(".")[0] + ".", "neutral", 3500);
        else router.push(vinculo.href);
        return;
      }
      if (done) {
        void run(item.id, () => uncompleteTaskAs({ shift_instance_id: sid, template_task_id: item.id }));
        return;
      }
      if (esLocal) {
        const gente = presentes ?? [];
        if (!gente.length) {
          toast("Nadie ha empezado turno. Empieza el tuyo en «Turnos» para marcar tareas.", "late", 5000);
          return;
        }
        if (gente.length === 1) {
          // Only one person in the local: it is theirs.
          if (item.task.requires_photo) {
            setPor(gente[0].profileId);
            setPhotoFor(item.task);
          } else void run(item.id, () => completeTaskAs({ shift_instance_id: sid, template_task_id: item.id, por: gente[0].profileId }));
          return;
        }
        setQuienPara(item.task);
        return;
      }
      if (item.task.requires_photo) {
        setPhotoFor(item.task);
        return;
      }
      void run(item.id, () => completeTaskAs({ shift_instance_id: sid, template_task_id: item.id }));
    },
    [shift, run, router, esLocal, presentes],
  );

  const elegir = React.useCallback(
    (profileId: string) => {
      const task = quienPara;
      setQuienPara(null);
      if (!task || !shift) return;
      try {
        window.localStorage.setItem(ULTIMO, profileId);
      } catch {}
      if (task.requires_photo) {
        setPor(profileId);
        setPhotoFor(task);
        return;
      }
      void run(task.id, () => completeTaskAs({ shift_instance_id: shift.instance.id, template_task_id: task.id, por: profileId }));
    },
    [quienPara, shift, run],
  );

  const camera =
    photoFor && shift ? (
      <PhotoCapture
        shiftInstanceId={shift.instance.id}
        taskId={photoFor.id}
        taskTitle={photoFor.title}
        restaurantId={restaurantId}
        upload={async (blob) => {
          const fd = new FormData();
          fd.append("file", blob, "foto.jpg");
          fd.append("shift_instance_id", shift.instance.id);
          fd.append("template_task_id", photoFor.id);
          const r = await uploadTurnoPhoto(fd);
          if (!r.ok) throw new Error(r.error);
          return r.url;
        }}
        onUploaded={(url) => {
          const task = photoFor;
          setPhotoFor(null);
          void run(task.id, () => completeTaskAs({ shift_instance_id: shift.instance.id, template_task_id: task.id, photo_url: url, ...(por ? { por } : {}) }));
          setPor(null);
        }}
        onClose={() => {
          setPhotoFor(null);
          setPor(null);
        }}
      />
    ) : null;

  const ultimo = quienPara ? ultimoQuien() : null;
  const gente = [...(presentes ?? [])].sort((a, b) => (a.profileId === ultimo ? -1 : b.profileId === ultimo ? 1 : 0));
  const quien = (
    <Sheet open={!!quienPara} onClose={() => setQuienPara(null)} side="center" title="¿Quién la hizo?">
      {quienPara ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[15px] text-muted">{quienPara.title}</p>
          <div className="grid grid-cols-2 gap-2.5">
            {gente.map((p) => (
              <Button key={p.profileId} size="lg" variant={p.profileId === ultimo ? "primary" : "ghost"} onClick={() => elegir(p.profileId)}>
                {p.nombre}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </Sheet>
  );

  return {
    toggle,
    busyId,
    camera: (
      <>
        {camera}
        {quien}
      </>
    ),
  };
}

/** router.refresh() every `ms` while the page is visible (the owner raises inmediatas from /hoy). */
export function useAutoRefresh(ms = 15_000) {
  const router = useRouter();
  React.useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = window.setInterval(poll, ms);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [router, ms]);
}

/** Instructions «1) … 2) …» as a numbered list when the row is opened. */
function Instrucciones({ text, full }: { text: string; full: boolean }) {
  const s = splitSteps(text);
  if (!full || !s.steps.length) return <>{text}</>;
  return (
    <span className="flex flex-col gap-1.5">
      {s.intro ? <span>{s.intro}</span> : null}
      <ol className="m-0 pl-5 flex flex-col gap-1">
        {s.steps.map((st, i) => (
          <li key={i}>{st}</li>
        ))}
      </ol>
      {s.note ? <span className="text-muted">{s.note}</span> : null}
    </span>
  );
}

/**
 * One task (template or inmediata) as a 76 px row: time · title + pill ·
 * 2-line description (tap to read it all) · round check / camera.
 */
export function TareaRow({
  item,
  shift,
  tz,
  onToggle,
  busy,
  readOnly,
  showTime = true,
  extra,
}: {
  item: ItemTarea;
  shift: TurnoShift;
  tz: string;
  onToggle: (item: ItemTarea) => void;
  busy?: boolean;
  readOnly?: boolean;
  showTime?: boolean;
  extra?: React.ReactNode;
}) {
  const [full, setFull] = React.useState(false);
  const done = item.estado === "hecha";
  const isInm = item.kind === "inmediata";
  const title = item.task.title;
  const vinculo = !isInm && esVinculo(item.task.vinculo) ? VINCULOS[item.task.vinculo] : null;
  const instr = item.task.instructions || vinculo?.ayuda || "";
  const photo = !isInm && item.task.requires_photo;
  const comp = !isInm ? shift.completions[item.id] : null;
  const quien = isInm
    ? item.task.status === "done" && item.task.completed_at
      ? `Hecha · ${horaDe(item.task.completed_at, tz)}`
      : item.task.assignee_name
        ? `Para ${item.task.assignee_name.split(" ")[0]}`
        : null
    : comp
      ? `${(comp.completed_by_name ?? "—").split(" ")[0]} · ${horaDe(comp.completed_at, tz)}`
      : null;
  const due = hhmm(item.task.due_time);
  const refs = !isInm ? (item.task.referencias ?? []).filter((r) => r && r.url) : [];
  const desc = done ? (
    (quien ?? undefined)
  ) : instr || refs.length ? (
    <>
      {instr ? <Instrucciones text={instr} full={full} /> : null}
      {refs.length ? (
        full ? (
          <span className="mt-2 flex flex-wrap gap-3">
            {refs.map((r) => (
              <span key={r.url} className="flex flex-col gap-1 w-[44%] max-w-[220px]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.url} alt={r.titulo} className="w-full rounded-lg border border-line" loading="lazy" />
                <span className="text-[13px] font-semibold">{r.titulo}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="block text-[13px] text-muted">{refs.length === 1 ? "1 foto de referencia" : `${refs.length} fotos de referencia`} · toca para ver</span>
        )
      ) : null}
    </>
  ) : (
    (quien ?? undefined)
  );
  return (
    <Row
      muted={done}
      time={showTime ? <span className={item.estado === "atrasada" ? "text-late" : undefined}>{due || (isInm ? "Ya" : "—")}</span> : undefined}
      title={
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{title}</span>
          {item.estado === "atrasada" ? <Pill tone="late">{item.tarde > 0 ? `Atrasada ${formatDuration(item.tarde)}` : "Atrasada"}</Pill> : null}
          {isInm && !done ? <Pill tone="brand">Inmediata</Pill> : null}
          {vinculo && !done ? <Pill tone="brand">{vinculo.href.includes("inventario") ? "Inventario" : "Caja"}</Pill> : null}
        </span>
      }
      desc={desc}
      full={full}
      onClick={(instr || refs.length) && !done ? () => setFull((f) => !f) : undefined}
      trailing={
        <>
          {extra}
          {readOnly ? null : (
            <span className={busy ? "opacity-50 pointer-events-none" : undefined}>
              <Check
                done={done}
                kind={photo ? "photo" : "check"}
                disabled={busy || shift.instance.status === "closed"}
                label={vinculo ? (done ? `Hecha: ${title}` : `Ir a verificar: ${title}`) : done ? `Desmarcar: ${title}` : photo ? `Tomar foto: ${title}` : `Marcar hecha: ${title}`}
                onToggle={() => onToggle(item)}
              />
            </span>
          )}
        </>
      }
    />
  );
}
