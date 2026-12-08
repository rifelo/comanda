import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { generarComprobantes } from "@/lib/pagos/comprobantes";
import { semanaAnterior } from "@/lib/pagos/comprobante";
import { todayInTz } from "@/lib/utils";

export const maxDuration = 300;

/**
 * Monday 6:00 a. m. Yopal (11:00 UTC): one pay receipt (PDF) per barista for
 * last week's closed turnos, in every org. The owner finds them in Equipo ›
 * Pagos, in /hoy «Por atender» and by asking Payo; each barista in Payo.
 * `?semana=YYYY-MM-DD` (a Monday) re-runs a week; `&rehacer=1` rebuilds.
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = createSupabaseAdminClient();
  const p = req.nextUrl.searchParams;
  const semana = /^\d{4}-\d{2}-\d{2}$/.test(p.get("semana") ?? "") ? p.get("semana")! : semanaAnterior(todayInTz("America/Bogota"));
  const { data: orgs, error } = await db.from("organizations").select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const resultados = [];
  for (const { id } of (orgs ?? []) as Array<{ id: string }>) {
    try {
      const r = await generarComprobantes(db, id, semana, { rehacer: p.get("rehacer") === "1" });
      if (r.generados.length || r.omitidos.length) resultados.push({ orgId: id, generados: r.generados.map((g) => `${g.persona} ${g.neto}`), omitidos: r.omitidos.length });
    } catch (e) {
      console.error("[cron pagos-semana]", id, e);
      resultados.push({ orgId: id, error: String(e) });
    }
  }
  return NextResponse.json({ semana, resultados });
}
