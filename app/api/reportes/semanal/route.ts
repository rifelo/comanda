import { NextResponse, type NextRequest } from "next/server";
import { requireUser } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { semanaAnterior } from "@/lib/pagos/comprobante";
import { esLunes, generarReporte, ORG_REPORTE, urlReporte } from "@/lib/reportes/semanal";
import { todayInTz } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** The week asked for, only for an admin of the café and only once that week is over. */
async function semanaPermitida(req: NextRequest): Promise<string | null> {
  const { profile } = await requireUser();
  const semana = req.nextUrl.searchParams.get("semana") ?? "";
  if (profile.role !== "admin" || profile.organization_id !== ORG_REPORTE) return null;
  return esLunes(semana) && semana <= semanaAnterior(todayInTz("America/Bogota")) ? semana : null;
}

/** Downloads the PDF of a week. */
export async function GET(req: NextRequest) {
  const semana = await semanaPermitida(req);
  const url = semana && (await urlReporte(createSupabaseAdminClient(), ORG_REPORTE, semana));
  if (!url) return NextResponse.json({ error: "Ese reporte no existe." }, { status: 404 });
  return NextResponse.redirect(url, 302);
}

/** Makes it (again), with today's figures. */
export async function POST(req: NextRequest) {
  const semana = await semanaPermitida(req);
  if (!semana) return NextResponse.json({ error: "No existe." }, { status: 404 });
  try {
    const reporte = await generarReporte(createSupabaseAdminClient(), ORG_REPORTE, semana);
    return reporte ? NextResponse.json({ reporte }) : NextResponse.json({ error: "Esa semana no tuvo ventas." }, { status: 409 });
  } catch (e) {
    console.error("[reporte-semanal]", semana, e);
    return NextResponse.json({ error: "No se pudo generar el reporte." }, { status: 500 });
  }
}
