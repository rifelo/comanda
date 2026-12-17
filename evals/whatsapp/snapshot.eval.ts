// Freezes the menu and the café data the agent reads, so eval results don't
// move when a price changes. Read-only on prod. Run: pnpm eval:whatsapp:menu
import { writeFileSync } from "node:fs";
import { test } from "vitest";
import { cargarEntorno } from "./entorno";

const ORG = "b069847f-7fb9-4ddb-a85d-9707da9a03d7";

test("congelar menú y datos del local", async () => {
  cargarEntorno();
  process.env.BACKEND = "neon";
  const { createSupabaseAdminClient } = await import("@/lib/supabase/admin");
  const { getPosCatalog } = await import("@/lib/pos/catalog");
  const db = createSupabaseAdminClient();
  const cat = await getPosCatalog({ organizationId: ORG, userId: null, orgName: "PA'YO", client: db });
  // Only what the agent and the order validation read; stock flags cleared (a case marks AGOTADO itself).
  const menu = {
    cats: cat.cats.filter((c) => c.id !== "fav" && c.id !== "combo"),
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- fields dropped on purpose (house recipes stay out of the repo)
    menu: cat.menu.map(({ recipe, prep, capas, script, visual, image, spec, fav, ...p }) => ({ ...p, stock: undefined })),
    modGroups: cat.modGroups,
  };
  writeFileSync("evals/whatsapp/menu.json", JSON.stringify(menu, null, 1) + "\n");

  const { data: num } = await db.from("whatsapp_numeros").select("direccion, horario, domicilios").eq("organization_id", ORG).order("agente_activo", { ascending: false }).limit(1).single();
  const { data: org } = await db.from("organizations").select("instagram, puntos_cercanos").eq("id", ORG).single();
  const local = {
    nombre: "PA'YO",
    direccion: num?.direccion ?? null,
    horario: num?.horario ?? null,
    domicilios: num?.domicilios ?? null,
    instagram: ((org?.instagram as string | null) ?? "").replace(/^@/, "") || null,
    // The real keys are not committed: same shape, fake numbers.
    pagos: "💸 Para el pago por transferencia puedes usar las siguientes llaves:\n\n📱 *Nequi:* 300 000 0000\n🔑 *Bold:* @bold3000000000",
    puntosCercanos: ((org?.puntos_cercanos as string | null) ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
  };
  writeFileSync("evals/whatsapp/local.json", JSON.stringify(local, null, 1) + "\n");
  console.log(`menú: ${menu.menu.length} productos · local: ${JSON.stringify({ ...local, pagos: "(falsos)" })}`);
});
