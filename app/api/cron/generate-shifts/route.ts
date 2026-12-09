import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { todayInTz } from "@/lib/utils";
import { todayIdxOf } from "@/lib/turno/state";
import { cerrarVencidos } from "@/lib/turno/entrega";

/**
 * Nightly cron entrypoint. Vercel Cron sends a Bearer token; we verify it
 * against CRON_SECRET so external callers can't trigger this.
 *
 * Generates one shift_instance per active template per restaurant for
 * "today" in each restaurant's local timezone — only for the templates that
 * run that weekday (`dias`, Monday first; a template without the mask runs
 * every day). Idempotent (uniq key).
 */
export async function GET(req: NextRequest) {
  // Vercel Cron auth — see https://vercel.com/docs/cron-jobs/manage-cron-jobs#secure-cron-jobs
  const authHeader = req.headers.get("authorization");
  const expected = `Bearer ${process.env.CRON_SECRET ?? ""}`;
  if (!process.env.CRON_SECRET || authHeader !== expected) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // Service role bypasses RLS — needed because we generate rows for every
  // restaurant across every org.
  const supa = createSupabaseAdminClient();

  // Restaurants + active templates are independent — fan out in parallel.
  const [
    { data: restaurants, error },
    { data: templates, error: tErr },
  ] = await Promise.all([
    supa.from("restaurants").select("id, timezone"),
    supa.from("checklist_templates").select("id, restaurant_id, dias").eq("active", true),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (tErr) return NextResponse.json({ error: tErr.message }, { status: 500 });

  // Build one row per (template, today-in-its-restaurant-tz).
  const tzByRestaurant = new Map<string, string>();
  for (const r of restaurants ?? []) tzByRestaurant.set(r.id, r.timezone);

  // A weekly turno (say, Saturdays) used to be created every night and sat
  // there as "not done" six days a week.
  const rows = (templates ?? []).flatMap((t) => {
    const date = todayInTz(tzByRestaurant.get(t.restaurant_id) ?? "America/Bogota");
    const dias = t.dias as boolean[] | null;
    if (Array.isArray(dias) && dias[todayIdxOf(date)] === false) return [];
    return [{ restaurant_id: t.restaurant_id as string, template_id: t.id as string, date, status: "open" as const }];
  });

  // Yesterday's turnos nobody handed over close now (lib/turno/cierre-auto):
  // task lists with nobody's name, paid turnos in the name of who worked them.
  let cerrados = 0;
  for (const r of restaurants ?? []) {
    cerrados += await cerrarVencidos(supa, r.id as string, (r.timezone as string | null) ?? "America/Bogota").catch((e) => {
      console.error("[generate-shifts] cierre auto", r.id, e);
      return 0;
    });
  }

  if (rows.length === 0) return NextResponse.json({ inserted: 0, cerrados });

  const { error: upErr, count } = await supa
    .from("shift_instances")
    .upsert(rows, {
      onConflict: "restaurant_id,template_id,date",
      ignoreDuplicates: true,
      count: "exact",
    });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  return NextResponse.json({ inserted: count ?? 0, cerrados });
}
