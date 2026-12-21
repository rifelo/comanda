import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { horarioTrabajado, horasTurno } from "./barista";
import { sinPago, tarifaDe } from "./server";
import { fechaCorta, filasTurnos, htmlComprobante, sumarDias, semanaTxt, totales, type DatosComprobante, type TurnoSemana } from "./comprobante";
import { pdfsDeHtml, recursosComprobante } from "./pdf";
import { comisionesSemana } from "./comisiones-server";
import { COMISIONES, parteDelEquipo } from "./comisiones";

/**
 * Weekly pay receipts: every Monday, one PDF per barista for the week before
 * (Monday → Sunday): the paid turnos (cuenta_pago) they closed that week ×
 * the org's rate, plus an equal share of the week's team commission pool
 * (lib/pagos/comisiones.ts), minus the advances not deducted yet. Stored in the private
 * bucket «pagos-comprobantes»; rows in barista_comprobantes. Opened through
 * /api/pagos/comprobante/<id> (owner/admin or the barista themself).
 */

const pesos = (n: number) => "$" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");

export const BUCKET_COMPROBANTES = "pagos-comprobantes";

export type Comprobante = {
  id: string;
  profileId: string;
  persona: string;
  semanaInicio: string;
  turnos: number;
  horas: number;
  bruto: number;
  adelantos: number;
  neto: number;
  creado: string;
  visto: boolean;
};

export type Adelanto = { id: string; profileId: string; persona: string; monto: number; concepto: string; fecha: string; comprobanteId: string | null };

/** Link that opens a receipt's PDF (checks who asks, then redirects to a short-lived signed URL). */
export const enlaceComprobante = (id: string) => `/api/pagos/comprobante/${id}`;

async function sedesDe(admin: SupabaseClient, orgId: string): Promise<string[]> {
  const { data } = await admin.from("restaurants").select("id").eq("organization_id", orgId);
  return (data ?? []).map((r: { id: string }) => r.id);
}

async function nombres(admin: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data } = await admin.from("profiles").select("id, full_name").in("id", ids);
  return new Map(((data ?? []) as Array<{ id: string; full_name: string | null }>).map((p) => [p.id, p.full_name?.trim() || "Barista"]));
}

/** Closed paid turnos of the week, by the person who closed them (people off the payroll left out). */
export async function turnosDeLaSemana(admin: SupabaseClient, orgId: string, lunes: string) {
  const [sedes, fuera] = await Promise.all([sedesDe(admin, orgId), sinPago(admin, orgId)]);
  const out = new Map<string, { sede: string; turnos: TurnoSemana[] }>();
  if (!sedes.length) return out;
  const { data, error } = await admin
    .from("shift_instances")
    .select("date, closed_by, restaurant_id, inicio, fin, template:checklist_templates!inner(name, inicio, fin, cuenta_pago)")
    .in("restaurant_id", sedes)
    .eq("status", "closed")
    .gte("date", lunes)
    .lte("date", sumarDias(lunes, 6));
  if (error) throw new Error(`turnos de la semana: ${error.message}`);
  for (const r of (data ?? []) as unknown as Array<{
    date: string;
    closed_by: string | null;
    restaurant_id: string;
    inicio: string | null;
    fin: string | null;
    template: { name: string; inicio: string; fin: string; cuenta_pago: boolean } | null;
  }>) {
    if (!r.closed_by || fuera.has(r.closed_by) || !r.template || r.template.cuenta_pago === false) continue;
    const e = out.get(r.closed_by) ?? { sede: r.restaurant_id, turnos: [] };
    e.turnos.push({ date: r.date, nombre: r.template.name, ...horarioTrabajado({ ...r, template: r.template }) });
    out.set(r.closed_by, e);
  }
  return out;
}

async function asegurarBucket(admin: SupabaseClient) {
  const { error } = await admin.storage.createBucket(BUCKET_COMPROBANTES, { public: false });
  if (error && !/exist/i.test(error.message)) throw new Error(`bucket: ${error.message}`);
}

export type ResultadoGenerar = { semana: string; generados: Comprobante[]; omitidos: string[] };

/**
 * Builds the receipts of the week starting `lunes`. Existing ones are kept
 * unless `rehacer` (then they are rebuilt with the same advances plus any new
 * pending ones). `soloPersona` limits it to one barista.
 */
export async function generarComprobantes(
  admin: SupabaseClient,
  orgId: string,
  lunes: string,
  opts: { rehacer?: boolean; soloPersona?: string; fechaPago?: string } = {},
): Promise<ResultadoGenerar> {
  const [tarifa, porPersona, existentes, bolsa] = await Promise.all([
    tarifaDe(admin, orgId),
    turnosDeLaSemana(admin, orgId, lunes),
    admin.from("barista_comprobantes").select("id, profile_id").eq("organization_id", orgId).eq("semana_inicio", lunes),
    sedesDe(admin, orgId).then((s) => comisionesSemana(admin, s, lunes)),
  ]);
  // Everyone with paid turnos this week shares the pool equally (counted before filtering by soloPersona).
  const equipo = porPersona.size;
  const parte = parteDelEquipo(bolsa.total, equipo);
  const nTorta = bolsa.torta / COMISIONES.porPedido;
  const nVasos = bolsa.vasos / COMISIONES.porVaso;
  const ya = new Map(((existentes.data ?? []) as Array<{ id: string; profile_id: string }>).map((c) => [c.profile_id, c.id]));
  let personas = [...porPersona.keys()];
  if (opts.soloPersona) personas = personas.filter((p) => p === opts.soloPersona);
  const omitidos = personas.filter((p) => ya.has(p) && !opts.rehacer);
  personas = personas.filter((p) => !omitidos.includes(p));
  if (!personas.length) return { semana: lunes, generados: [], omitidos };

  // Advances: the pending ones, plus those already on this week's receipt when rebuilding it.
  const { data: ads } = await admin
    .from("barista_adelantos")
    .select("id, profile_id, monto_cop, concepto, fecha, comprobante_id")
    .eq("organization_id", orgId)
    .in("profile_id", personas)
    .order("fecha", { ascending: true });
  const adelantos = ((ads ?? []) as Array<{ id: string; profile_id: string; monto_cop: number; concepto: string; fecha: string; comprobante_id: string | null }>).filter(
    (a) => a.comprobante_id === null || a.comprobante_id === ya.get(a.profile_id),
  );

  const nombre = await nombres(admin, personas);
  const fechaPago = opts.fechaPago ?? sumarDias(lunes, 7);
  const datos = personas.map((p) => {
    const d: DatosComprobante = {
      persona: nombre.get(p) ?? "Barista",
      semana: semanaTxt(lunes),
      fechaPago: fechaCorta(fechaPago),
      tarifa,
      turnos: filasTurnos(porPersona.get(p)!.turnos, horasTurno),
      adelantos: adelantos.filter((a) => a.profile_id === p).map((a) => ({ concepto: a.concepto, fecha: fechaCorta(a.fecha), monto: a.monto_cop })),
      comisiones: parte
        ? [
            {
              concepto: "Comisiones del equipo",
              detalle: `${nTorta} pedidos con torta o pastel + ${nVasos} vasos calificados = ${pesos(bolsa.total)} ÷ ${equipo}`,
              monto: parte,
            },
          ]
        : [],
    };
    return { p, d };
  });

  const r = await recursosComprobante();
  const pdfs = await pdfsDeHtml(datos.map(({ d }) => htmlComprobante(d, r)));
  await asegurarBucket(admin);

  const generados: Comprobante[] = [];
  for (const [i, { p, d }] of datos.entries()) {
    const t = totales(d);
    const ruta = `${orgId}/${lunes}/${p}.pdf`;
    const up = await admin.storage.from(BUCKET_COMPROBANTES).upload(ruta, pdfs[i], { contentType: "application/pdf", upsert: true });
    if (up.error) throw new Error(`subir PDF: ${up.error.message}`);
    const fila = {
      organization_id: orgId,
      restaurant_id: porPersona.get(p)!.sede,
      profile_id: p,
      semana_inicio: lunes,
      turnos: d.turnos.length,
      horas: t.horas,
      tarifa_cop: tarifa,
      bruto_cop: t.bruto,
      adelantos_cop: t.descuento,
      neto_cop: t.neto,
      detalle: d,
      pdf_path: ruta,
      visto_at: null,
      updated_at: new Date().toISOString(),
    };
    const { data: row, error } = await admin
      .from("barista_comprobantes")
      .upsert(fila, { onConflict: "organization_id,profile_id,semana_inicio" })
      .select("id, created_at")
      .single();
    if (error || !row) throw new Error(`guardar comprobante: ${error?.message ?? "sin fila"}`);
    const id = (row as { id: string }).id;
    const usados = adelantos.filter((a) => a.profile_id === p).map((a) => a.id);
    if (usados.length) await admin.from("barista_adelantos").update({ comprobante_id: id }).in("id", usados);
    generados.push({
      id,
      profileId: p,
      persona: d.persona,
      semanaInicio: lunes,
      turnos: d.turnos.length,
      horas: t.horas,
      bruto: t.bruto,
      adelantos: t.descuento,
      neto: t.neto,
      creado: (row as { created_at: string }).created_at,
      visto: false,
    });
  }
  return { semana: lunes, generados, omitidos };
}

type FilaComprobante = {
  id: string;
  profile_id: string;
  semana_inicio: string;
  turnos: number;
  horas: number | string;
  bruto_cop: number;
  adelantos_cop: number;
  neto_cop: number;
  created_at: string;
  visto_at: string | null;
};

/** Receipts, newest week first; `profileId` = only that person's. */
export async function listarComprobantes(admin: SupabaseClient, orgId: string, opts: { profileId?: string; semana?: string; id?: string; limite?: number } = {}): Promise<Comprobante[]> {
  let q = admin
    .from("barista_comprobantes")
    .select("id, profile_id, semana_inicio, turnos, horas, bruto_cop, adelantos_cop, neto_cop, created_at, visto_at")
    .eq("organization_id", orgId)
    .order("semana_inicio", { ascending: false })
    .limit(opts.limite ?? 40);
  if (opts.profileId) q = q.eq("profile_id", opts.profileId);
  if (opts.semana) q = q.eq("semana_inicio", opts.semana);
  if (opts.id) q = q.eq("id", opts.id);
  const { data } = await q;
  const filas = (data ?? []) as FilaComprobante[];
  const nombre = await nombres(admin, [...new Set(filas.map((f) => f.profile_id))]);
  return filas
    .map((f) => ({
      id: f.id,
      profileId: f.profile_id,
      persona: nombre.get(f.profile_id) ?? "Barista",
      semanaInicio: f.semana_inicio,
      turnos: f.turnos,
      horas: Number(f.horas),
      bruto: f.bruto_cop,
      adelantos: f.adelantos_cop,
      neto: f.neto_cop,
      creado: f.created_at,
      visto: !!f.visto_at,
    }))
    .sort((a, b) => b.semanaInicio.localeCompare(a.semanaInicio) || a.persona.localeCompare(b.persona, "es"));
}

/** Signed URL of a receipt's PDF if `quien` may open it (admin of the org, or its barista). */
export async function urlComprobante(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  quien: { profileId: string; esAdmin: boolean },
): Promise<string | null> {
  const { data } = await admin.from("barista_comprobantes").select("profile_id, pdf_path, visto_at").eq("organization_id", orgId).eq("id", id).maybeSingle();
  const c = data as { profile_id: string; pdf_path: string | null; visto_at: string | null } | null;
  if (!c?.pdf_path || (!quien.esAdmin && c.profile_id !== quien.profileId)) return null;
  if (c.profile_id === quien.profileId && !c.visto_at) await admin.from("barista_comprobantes").update({ visto_at: new Date().toISOString() }).eq("id", id);
  const { data: s } = await admin.storage.from(BUCKET_COMPROBANTES).createSignedUrl(c.pdf_path, 60 * 10);
  return s?.signedUrl ?? null;
}

export async function registrarAdelanto(
  admin: SupabaseClient,
  orgId: string,
  a: { profileId: string; monto: number; concepto?: string; fecha: string; creadoPor: string },
): Promise<string> {
  const { data, error } = await admin
    .from("barista_adelantos")
    .insert({ organization_id: orgId, profile_id: a.profileId, monto_cop: Math.round(a.monto), concepto: a.concepto?.trim() || "Adelanto de nómina", fecha: a.fecha, created_by: a.creadoPor })
    .select("id")
    .single();
  if (error || !data) throw new Error(`adelanto: ${error?.message ?? "sin fila"}`);
  return (data as { id: string }).id;
}

/** Advances not yet deducted (or all of the last ones with `todos`). */
export async function listarAdelantos(admin: SupabaseClient, orgId: string, opts: { profileId?: string; todos?: boolean } = {}): Promise<Adelanto[]> {
  let q = admin
    .from("barista_adelantos")
    .select("id, profile_id, monto_cop, concepto, fecha, comprobante_id")
    .eq("organization_id", orgId)
    .order("fecha", { ascending: false })
    .limit(50);
  if (opts.profileId) q = q.eq("profile_id", opts.profileId);
  if (!opts.todos) q = q.is("comprobante_id", null);
  const { data } = await q;
  const filas = (data ?? []) as Array<{ id: string; profile_id: string; monto_cop: number; concepto: string; fecha: string; comprobante_id: string | null }>;
  const nombre = await nombres(admin, [...new Set(filas.map((f) => f.profile_id))]);
  return filas.map((f) => ({ id: f.id, profileId: f.profile_id, persona: nombre.get(f.profile_id) ?? "Barista", monto: f.monto_cop, concepto: f.concepto, fecha: f.fecha, comprobanteId: f.comprobante_id }));
}

/** Deletes an advance that hasn't been deducted yet. */
export async function borrarAdelanto(admin: SupabaseClient, orgId: string, id: string): Promise<boolean> {
  const { data } = await admin.from("barista_adelantos").delete().eq("organization_id", orgId).eq("id", id).is("comprobante_id", null).select("id");
  return !!(data as unknown[] | null)?.length;
}
