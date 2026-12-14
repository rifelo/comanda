import { requireAdmin } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Button, PageHeader } from "@/components/ui";
import { entrarVistaTablet } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ver como la tablet · Comanda" };

/** «Ver como la tablet»: explains the view and opens it for one sede. */
export default async function VistaTabletPage() {
  const { profile } = await requireAdmin();
  const supabase = await createSupabaseServerClient();
  const { data: sedes } = await supabase.from("restaurants").select("id, name").eq("organization_id", profile.organization_id).order("name");
  return (
    <div className="flex flex-col gap-5" style={{ maxWidth: 640 }}>
      <PageHeader title="Ver como la tablet" sub="Las mismas pantallas que ve el equipo en la tablet del local." />
      <ul className="m-0 flex flex-col gap-2 pl-5 text-[15px]">
        <li>Ves «Turnos de hoy», la Caja con «¿Quién cuenta?», la Ayuda sin historial y el inventario del equipo.</li>
        <li>Este navegador queda como una tablet más del local hasta que toques «Salir de la vista tablet».</li>
        <li>Lo que hagas cuenta de verdad: si empiezas un turno, marcas una tarea o cuentas la caja, queda guardado.</li>
      </ul>
      <div className="flex flex-wrap gap-3">
        {(sedes ?? []).map((s) => (
          <form key={s.id as string} action={entrarVistaTablet}>
            <input type="hidden" name="sede" value={s.id as string} />
            <Button type="submit" size="lg">
              {(sedes ?? []).length > 1 ? `Ver la tablet de ${s.name as string}` : "Entrar a la vista tablet"}
            </Button>
          </form>
        ))}
      </div>
    </div>
  );
}
