import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { urlComprobante } from "@/lib/pagos/comprobantes";

export const dynamic = "force-dynamic";

/** Opens a weekly pay receipt: admins of the org, or the barista it belongs to. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "No existe." }, { status: 404 });
  const { profile } = await requireUser();
  const url = await urlComprobante(createSupabaseAdminClient(), profile.organization_id, id, { profileId: profile.id, esAdmin: profile.role === "admin" });
  if (!url) return NextResponse.json({ error: "Ese comprobante no existe o no es tuyo." }, { status: 404 });
  return NextResponse.redirect(url, 302);
}
