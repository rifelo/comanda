import { ensureTodayInstances, getTurnoBoard } from "@/lib/turno/server";
import { listaTareas, turnoActual } from "@/lib/turno/hoy";
import { assignedFor, turnoProgress } from "@/lib/turno/state";
import { cuentasBaristas, proximoTurnoDe } from "@/lib/pagos/server";
import { diaLabel, horaCorta } from "@/lib/pagos/barista";
import { listarConversaciones, mensajesDe } from "@/lib/asistente/db";
import { PROCEDIMIENTOS } from "@/lib/asistente/conocimiento.generated";
import { nowInTz, todayInTz } from "@/lib/utils";
import { param, requireEquipo, soloEnCelular, withQuery, type SearchParams } from "../_components/gate";
import { body, display } from "@/app/menu/fonts";
import { ChatScreen, type ResumenHoy } from "./chat-screen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Hoy · PA'YO" };

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

/** «Lunes 7 dic», deterministic (no Intl in SSR). */
function fechaLarga(yyyyMMdd: string): string {
  const [y, m, d] = yyyyMMdd.split("-").map(Number);
  return `${DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MESES[m - 1]}`;
}

function saludo(hhmmNow: string): string {
  const h = Number(hhmmNow.slice(0, 2));
  return h < 12 ? "Buenos días" : h < 18 ? "Buenas tardes" : "Buenas noches";
}

/**
 * The barista's phone app home (canvas «PA'YO · App del barista»): one
 * conversation with today on top — their turno, what they've earned, the
 * tasks left — and «Ayuda» underneath, which also knows their pay.
 */
export default async function ChatPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const ctx = await requireEquipo(withQuery("/turno/chat", sp, ["c"]));
  soloEnCelular(ctx, "/turno/ayuda");
  const hoy = todayInTz(ctx.sede.tz);
  const now = nowInTz(ctx.sede.tz);
  await ensureTodayInstances(ctx, hoy);
  const pedida = param(sp, "c");
  const [data, cuentas, proximo, conversaciones, mensajes] = await Promise.all([
    getTurnoBoard(ctx),
    cuentasBaristas(ctx.admin, ctx.organizationId, [ctx.actor.profileId]),
    proximoTurnoDe(ctx.admin, ctx.restaurantId, ctx.actor.profileId, hoy, now),
    listarConversaciones(ctx),
    pedida ? mensajesDe(ctx, pedida) : Promise.resolve([]),
  ]);

  // Today's turno: the one this person is scheduled on, else the one running now.
  const mio = (t: (typeof data.turnos)[number]) => assignedFor(data.assignments, t.template.id, data.todayIdx, null) === ctx.actor.profileId;
  const shift = data.turnos.find(mio) ?? turnoActual(data.turnos, now, { asignado: mio });
  const prog = shift ? turnoProgress(shift.tasks, shift.completions) : null;
  const pendiente = shift
    ? listaTareas({ tasks: shift.tasks, done: (t) => !!shift.completions[t.id], adHoc: shift.adHoc, now, inicio: shift.template.inicio, fin: shift.template.fin }).pendientes[0]
    : undefined;
  const cuenta = cuentas.get(ctx.actor.profileId)!;

  const resumen: ResumenHoy = {
    saludo: saludo(now),
    nombre: ctx.actor.fullName.trim().split(/\s+/)[0] ?? "",
    nombreCompleto: ctx.actor.fullName,
    rol: ctx.actor.role === "admin" ? "Administrador" : "Barista",
    sede: ctx.sede.name,
    fecha: fechaLarga(hoy),
    turno: shift
      ? {
          id: shift.instance.id,
          nombre: shift.template.name,
          horario: `${horaCorta(shift.template.inicio)} – ${horaCorta(shift.template.fin)}`,
          mio: mio(shift),
          abierto: !!shift.instance.opened_by,
          cerrado: shift.instance.status === "closed",
        }
      : null,
    tareas: prog ? { hechas: prog.done, total: prog.total, falta: pendiente?.task.title ?? null } : null,
    acumulado: { monto: cuenta.acumulado.monto, turnos: cuenta.acumulado.lineas.length },
    proximo: proximo ? { cuando: diaLabel(proximo.date, hoy), nombre: proximo.nombre, horario: `${horaCorta(proximo.inicio)} – ${horaCorta(proximo.fin)}` } : null,
  };

  const abierta = pedida && conversaciones.some((c) => c.id === pedida) ? pedida : null;
  return (
    <div className={`${display.variable} ${body.variable}`}>
      <ChatScreen
        resumen={resumen}
        conversaciones={conversaciones}
        inicial={{ id: abierta, mensajes: abierta ? mensajes : [] }}
        fuentes={Object.fromEntries(PROCEDIMIENTOS.map((p) => [p.codigo, { titulo: p.titulo, driveId: p.driveId }]))}
      />
    </div>
  );
}
