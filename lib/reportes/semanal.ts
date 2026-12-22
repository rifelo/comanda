import "server-only";
import { readFile } from "fs/promises";
import path from "path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runAs } from "@/lib/neon/sql";
import { comisionesSemana } from "@/lib/pagos/comisiones-server";
import { turnosDeLaSemana } from "@/lib/pagos/comprobantes";
import { semanaTxt, sumarDias } from "@/lib/pagos/comprobante";
import { pdfReporte, recursosComprobante } from "@/lib/pagos/pdf";
import { escribirNotas } from "./notas";
import { armarNotas, dice, resumirSemana, type FilasSemana, type ItemFila, type NotasSemana, type Resena, type SemanaCalif, type SemanaVentas, type TurnoFila, type VentaFila } from "./semanal-calculo";
import { htmlReporte } from "./semanal-html";

/**
 * The team's weekly report (Monday → Sunday) as a PDF: sales, turnos,
 * commissions and the week's reviews, no pay or hours of anyone. Written every
 * Monday by /api/cron/reporte-semanal; the owner downloads it in Payo and
 * shares it. Files only, no table: `<org>/<lunes>.pdf`, plus `<lunes>.json`
 * with its words, so remaking a week keeps them.
 */
export const BUCKET_REPORTES = "reportes-semanales";
/** The report carries Café Pa' Yo's brand: only that organization gets it. */
export const ORG_REPORTE = "b069847f-7fb9-4ddb-a85d-9707da9a03d7";
/** First week with the team commission. */
const PRIMERA_COMISION = "2026-12-14";

export type ReporteSemanal = { lunes: string; semana: string; generado: string };

// Dev and previews share the storage project with production: keep their files apart.
const carpeta = (orgId: string) => (process.env.VERCEL_ENV === "production" ? orgId : `dev/${orgId}`);
export const esLunes = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f) && new Date(`${f}T12:00:00Z`).getUTCDay() === 1;

const L = (c: string) => `(${c} at time zone 'America/Bogota')`;

async function leerSemana(admin: SupabaseClient, orgId: string, lunes: string): Promise<FilasSemana | null> {
  const desde = `${lunes}T05:00:00Z`;
  const hasta = `${sumarDias(lunes, 7)}T05:00:00Z`;
  const [sedes] = await runAs("service", [
    {
      text: `select r.id from restaurants r join ordenes o on o.restaurant_id = r.id where r.organization_id = $1 and o.status = 'pagada' and o.created_at >= $2 and o.created_at < $3 group by r.id order by count(*) desc limit 1`,
      params: [orgId, desde, hasta],
    },
  ]);
  const sede = sedes[0]?.id as string | undefined;
  if (!sede) return null;
  const semanasCom: string[] = [];
  for (let l = PRIMERA_COMISION; l <= lunes; l = sumarDias(l, 7)) semanasCom.push(l);

  const [filas, porPersona, comisiones] = await Promise.all([
    runAs("service", [
      { text: `select id, total_cop::int t, canal, order_type, se_lo_llevamos, customer_names, ${L("created_at")}::date::text d, to_char(${L("created_at")}, 'HH24:MI') h from ordenes where restaurant_id = $1 and status = 'pagada' and created_at >= $2 and created_at < $3 order by created_at`, params: [sede, desde, hasta] },
      { text: `select i.orden_id, i.name, i.qty::int q, c.label cat from orden_items i join ordenes o on o.id = i.orden_id left join productos p on p.id = i.producto_id left join producto_categorias c on c.id = p.category_id where o.restaurant_id = $1 and o.status = 'pagada' and o.created_at >= $2 and o.created_at < $3`, params: [sede, desde, hasta] },
      { text: `select date_trunc('week', ${L("created_at")})::date::text w, count(*)::int n, sum(total_cop)::int t, count(distinct ${L("created_at")}::date)::int dias from ordenes where restaurant_id = $1 and status = 'pagada' and created_at < $2 group by 1 order by 1`, params: [sede, hasta] },
      { text: `select date_trunc('week', ${L("c.usada_at")})::date::text w, count(estrellas)::int n, coalesce(avg(estrellas), 0)::float prom, count(*) filter (where estrellas = 5)::int cinco, count(distinct cliente_id) filter (where estrellas is not null)::int cli from calificaciones c join ordenes o on o.id = c.orden_id where o.restaurant_id = $1 and usada_at < $2 group by 1 order by 1`, params: [sede, hasta] },
      { text: `select count(*)::int n, count(usada_at)::int u from calificaciones c join ordenes o on o.id = c.orden_id where o.restaurant_id = $1 and o.status = 'pagada' and o.created_at >= $2 and o.created_at < $3`, params: [sede, desde, hasta] },
      { text: `select coalesce(p.full_name, 'Barista') n, s.date::text d, left(coalesce(s.inicio, t.inicio)::text, 5) i, left(coalesce(s.fin, t.fin)::text, 5) f, to_char(${L("s.opened_at")}, 'HH24:MI') a, coalesce(t.maneja_caja, false) caja from shift_instances s join checklist_templates t on t.id = s.template_id join profiles p on p.id = s.closed_by where s.restaurant_id = $1 and s.date >= $2::date and s.date < $3::date and s.status = 'closed' and t.cuenta_pago order by s.date, 3`, params: [sede, lunes, sumarDias(lunes, 7)] },
      { text: `select ${L("c.usada_at")}::date::text d, c.estrellas::int e, c.customer_name n, c.sugerencia s, c.items->0->>'name' b, c.usada_at >= $2 suya from calificaciones c join ordenes o on o.id = c.orden_id where o.restaurant_id = $1 and usada_at < $3 and estrellas is not null order by c.usada_at desc`, params: [sede, desde, hasta] },
    ]),
    turnosDeLaSemana(admin, orgId, lunes),
    Promise.all(semanasCom.slice(-8).map(async (l) => ({ l, c: await comisionesSemana(admin, [sede], l) }))),
  ]);
  const [ventas, items, semanas, calificaciones, escaneos, turnos, todas] = filas;
  const ids = [...porPersona.keys()];
  const { data: gente } = ids.length ? await admin.from("profiles").select("full_name").in("id", ids) : { data: [] };
  const resenas = todas as unknown as Array<Resena & { suya: boolean }>;
  return {
    lunes,
    ventas: ventas as unknown as VentaFila[],
    items: items as unknown as ItemFila[],
    semanas: semanas as unknown as SemanaVentas[],
    calificaciones: calificaciones as unknown as SemanaCalif[],
    escaneos: escaneos[0] as unknown as FilasSemana["escaneos"],
    turnos: turnos as unknown as TurnoFila[],
    resenas: resenas.filter((r) => r.suya),
    conTexto: resenas.filter((r) => dice(r.s)).length,
    comision: comisiones.at(-1)?.c ?? { dias: [], torta: 0, vasos: 0, total: 0 },
    historiaComisiones: comisiones.map(({ l, c }) => ({ lunes: l, torta: c.torta, vasos: c.vasos, total: c.total })).reverse(),
    equipo: ((gente ?? []) as Array<{ full_name: string | null }>).map((g) => g.full_name ?? "Barista"),
  };
}

async function recursos() {
  const raiz = /*turbopackIgnore: true*/ process.cwd();
  const leer = (p: string) => readFile(path.join(/*turbopackIgnore: true*/ raiz, p));
  const [letras, icono, emojis] = await Promise.all([recursosComprobante(), leer("public/brand/cafe-payo-icono.svg"), leer("lib/reportes/emojis.woff2")]);
  return { ...letras, icono: icono.toString("base64"), emojis: emojis.toString("base64") };
}

async function notasGuardadas(admin: SupabaseClient, ruta: string): Promise<NotasSemana | null> {
  const { data } = await admin.storage.from(BUCKET_REPORTES).download(ruta);
  if (!data) return null;
  try {
    return JSON.parse(await data.text()) as NotasSemana;
  } catch {
    return null;
  }
}

/** Makes (or remakes, with today's figures and the same words) the report of a week. Null when nothing was sold. */
export async function generarReporte(admin: SupabaseClient, orgId: string, lunes: string): Promise<ReporteSemanal | null> {
  const filas = await leerSemana(admin, orgId, lunes);
  if (!filas) return null;
  const r = resumirSemana(filas);
  const { error: eb } = await admin.storage.createBucket(BUCKET_REPORTES, { public: false });
  if (eb && !/exist/i.test(eb.message)) throw new Error(`bucket: ${eb.message}`);
  const base = `${carpeta(orgId)}/${lunes}`;
  let notas = await notasGuardadas(admin, `${base}.json`);
  if (!notas) {
    const ia = await escribirNotas(r);
    notas = armarNotas(r, ia);
    // Without the AI the words are a stopgap: the next remake tries again.
    if (ia) await admin.storage.from(BUCKET_REPORTES).upload(`${base}.json`, Buffer.from(JSON.stringify(notas)), { contentType: "application/json", upsert: true });
  }
  const pdf = await pdfReporte(htmlReporte(r, notas, await recursos()), r.resenas.length);
  const up = await admin.storage.from(BUCKET_REPORTES).upload(`${base}.pdf`, pdf, { contentType: "application/pdf", upsert: true, cacheControl: "0" });
  if (up.error) throw new Error(`subir PDF: ${up.error.message}`);
  return { lunes, semana: semanaTxt(lunes), generado: new Date().toISOString() };
}

/** Reports ready to download, newest first. */
export async function listarReportes(admin: SupabaseClient, orgId: string, limite = 12): Promise<ReporteSemanal[]> {
  const { data } = await admin.storage.from(BUCKET_REPORTES).list(carpeta(orgId), { limit: 200, sortBy: { column: "name", order: "desc" } });
  return (data ?? [])
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.pdf$/.test(f.name))
    .slice(0, limite)
    .map((f) => ({ lunes: f.name.slice(0, 10), semana: semanaTxt(f.name.slice(0, 10)), generado: f.updated_at ?? f.created_at ?? "" }));
}

/** Short-lived link that downloads the PDF. */
export async function urlReporte(admin: SupabaseClient, orgId: string, lunes: string): Promise<string | null> {
  const { data } = await admin.storage.from(BUCKET_REPORTES).createSignedUrl(`${carpeta(orgId)}/${lunes}.pdf`, 60 * 10, { download: `reporte-semanal-${lunes}.pdf` });
  return data?.signedUrl ?? null;
}
