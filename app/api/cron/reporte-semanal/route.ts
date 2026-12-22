import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { semanaAnterior } from "@/lib/pagos/comprobante";
import { esLunes, generarReporte, ORG_REPORTE } from "@/lib/reportes/semanal";
import { todayInTz } from "@/lib/utils";

export const maxDuration = 300;

/**
 * Monday 6:20 a. m. Yopal (11:20 UTC): last week's team report (PDF), which
 * the owner downloads from Payo. `?semana=YYYY-MM-DD` (a Monday) makes another
 * week. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const pedida = req.nextUrl.searchParams.get("semana");
  if (pedida && !esLunes(pedida)) return NextResponse.json({ error: "semana debe ser un lunes" }, { status: 400 });
  const semana = pedida ?? semanaAnterior(todayInTz("America/Bogota"));
  try {
    return NextResponse.json({ semana, reporte: await generarReporte(createSupabaseAdminClient(), ORG_REPORTE, semana) });
  } catch (e) {
    console.error("[cron reporte-semanal]", semana, e);
    return NextResponse.json({ semana, error: String(e) }, { status: 500 });
  }
}
