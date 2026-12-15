import { leerDomiciliarios } from "@/lib/pos/domiciliarios";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCombosView } from "@/lib/db/combos";
import { getModificadores } from "@/lib/db/modificadores";
import type { ProductoCategoria } from "@/lib/types";
import {
  COMBO_CAT,
  FAV_CAT,
  type PosCatalog,
  type PosCombo,
  type PosMenuItem,
  type PosModGroup,
  type PosRecipeLine,
  prepSteps,
  type PosBarista,
} from "./types";
import { coffeeGramsOf, drinkSpec, type RecipeLine } from "./drink-label";
import { rankPairs, rankTopSellers, TOP_SELLERS_DAYS, type SoldLine } from "./top-sellers";
import { rankNombres, type NombreFrecuente } from "./nombres";
import { armarFicha, esOpcion16, fichaATexto, parseFichaCapas, sustituiblesDe, tam16DeOpciones, type BloqueVista, type IngInfo, type OpcionRecetaRow } from "@/lib/recetas/capas";

/**
 * Build the live POS catalog for an org from the catálogo/combos/modificadores
 * tables, shaped into the structures the terminal UI consumes.
 *
 * Modifier→product linkage lives in `producto_modifier_groups` (added in
 * migration 0019). When an org hasn't mapped any product yet (empty table),
 * we fall back to attaching *all* groups to every product so the experience
 * stays rich; once even one mapping exists, mappings are respected verbatim.
 */
export async function getPosCatalog({
  organizationId,
  userId,
  orgName,
  client,
}: {
  organizationId: string;
  /** `null` for a paired POS device (no user → no personal favorites). */
  userId: string | null;
  orgName: string;
  /** Service-role client for the device path; defaults to the RLS client. */
  client?: SupabaseClient;
}): Promise<PosCatalog> {
  const supabase = client ?? (await createSupabaseServerClient());

  const [
    { data: productos },
    { data: recetaRows },
    { data: categorias },
    { data: favorites },
    { data: modLinks },
    combosView,
    modGroupsList,
    { data: orgRow },
    equipo,
    vendidas,
    { data: optRecetaRows },
    nombres,
    { data: numeroRows },
  ] = await Promise.all([
    supabase
      .from("productos")
      .select(
        "id, category_id, name, description, sku, price_cop, stock_status, image_url, preparacion, recomendacion, capas, referencia_visual",
      )
      .eq("organization_id", organizationId)
      .order("name"),
    // Recipes drive the cup label's spec box ("2 SHOTS · 18 G").
    supabase
      .from("receta_items")
      .select("producto_id, ingrediente_id, qty, unit, note, position, ingredientes(name, unit)")
      .eq("organization_id", organizationId),
    supabase
      .from("producto_categorias")
      .select("id, organization_id, parent_id, label, position, created_at, imprime_etiqueta, empaque")
      .eq("organization_id", organizationId)
      .order("position"),
    userId
      ? supabase
          .from("producto_favorites")
          .select("producto_id")
          .eq("user_id", userId)
      : Promise.resolve({ data: [] as { producto_id: string }[] }),
    supabase
      .from("producto_modifier_groups")
      .select("producto_id, group_id")
      .eq("organization_id", organizationId),
    getCombosView(organizationId, client),
    getModificadores(organizationId, client),
    supabase
      .from("organizations")
      .select("instagram, sticker_url, cup_url, label_art_url, transferencia_llave, transferencia_titular, datafono_liquidacion, domiciliarios, recibo_encabezado, recibo_pie, recibo_logo_url, recibo_nombre")
      .eq("id", organizationId)
      .maybeSingle(),
    getEquipo(organizationId),
    getVendidas(supabase, organizationId),
    // What an option adds/takes out of the drink: the comanda shows the amounts with it.
    supabase
      .from("modifier_option_receta")
      .select("option_id, ingrediente_id, reemplaza_id, qty, ingredientes!modifier_option_receta_ingrediente_id_fkey(name, unit), reemplaza:ingredientes!modifier_option_receta_reemplaza_id_fkey(name)")
      .eq("organization_id", organizationId),
    getNombres(supabase, organizationId),
    // Where couriers pick orders up (the café's WhatsApp number keeps the address).
    supabase.from("whatsapp_numeros").select("direccion, agente_activo").eq("organization_id", organizationId),
  ]);

  // ── categories: resolve each product's top-level tab + sub label ──────────
  const cats = (categorias ?? []) as ProductoCategoria[];
  // producto_id → recipe lines (name + unit + qty), for the cup label spec.
  const recipeByProduct = new Map<string, RecipeLine[]>();
  // producto_id → the recipe as displayed (long-press on a tile), in line order.
  const shownByProduct = new Map<string, Array<PosRecipeLine & { position: number }>>();
  // ingrediente_id → name/unit, for the layers of the ficha técnica.
  const ingInfo = new Map<string, IngInfo>();
  for (const r of (recetaRows ?? []) as Array<Record<string, unknown>>) {
    const ing = r.ingredientes as { name: string; unit: string } | null;
    if (!ing) continue;
    ingInfo.set(r.ingrediente_id as string, { name: ing.name, unit: ing.unit });
    const pid = r.producto_id as string;
    const arr = recipeByProduct.get(pid) ?? [];
    arr.push({ name: ing.name, unit: ing.unit, qty: Number(r.qty) });
    recipeByProduct.set(pid, arr);
    const shown = shownByProduct.get(pid) ?? [];
    shown.push({ name: ing.name, qty: Number(r.qty), unit: (r.unit as string | null) || ing.unit, note: (r.note as string | null) ?? null, position: Number(r.position ?? 0) });
    shownByProduct.set(pid, shown);
  }

  const catById = new Map<string, ProductoCategoria>();
  for (const c of cats) catById.set(c.id, c);

  const topLevelOf = (id: string | null): ProductoCategoria | null => {
    let cur = id ? catById.get(id) ?? null : null;
    while (cur && cur.parent_id) cur = catById.get(cur.parent_id) ?? null;
    return cur;
  };

  // ── modifier groups: map to UI shape, keyed by id ─────────────────────────
  const optRecipe = new Map<string, Array<{ name: string; qty: number; unit: string; reemplaza?: string }>>();
  // option_id → raw rows (ids), for the 16 oz column and «sustituible» of the ficha.
  const optRows = new Map<string, Array<Omit<OpcionRecetaRow, "optionName">>>();
  for (const r of (optRecetaRows ?? []) as Array<Record<string, unknown>>) {
    const ing = r.ingredientes as { name: string; unit: string } | null;
    if (!ing) continue;
    if (!ingInfo.has(r.ingrediente_id as string)) ingInfo.set(r.ingrediente_id as string, { name: ing.name, unit: ing.unit });
    const raw = optRows.get(r.option_id as string) ?? [];
    raw.push({ ingredienteId: r.ingrediente_id as string, ingredienteName: ing.name, reemplazaId: (r.reemplaza_id as string | null) ?? null, qty: Number(r.qty) });
    optRows.set(r.option_id as string, raw);
    const arr = optRecipe.get(r.option_id as string) ?? [];
    const reemplaza = (r.reemplaza as { name: string } | null)?.name;
    arr.push({ name: ing.name, qty: Number(r.qty), unit: ing.unit, ...(reemplaza ? { reemplaza } : {}) });
    optRecipe.set(r.option_id as string, arr);
  }
  const modGroups: Record<string, PosModGroup> = {};
  for (const g of modGroupsList) {
    modGroups[g.id] = {
      id: g.id,
      name: g.name,
      type: g.type === "multiple" ? "multi" : "single",
      required: g.required,
      options: g.options
        .filter((o) => o.available)
        .map((o) => {
          const recipe = optRecipe.get(o.id);
          const prep = o.preparacion?.trim();
          return { name: o.name, delta: o.price_delta_cop, ...(recipe ? { recipe } : {}), ...(prep ? { prep } : {}) };
        }),
    };
  }
  const allGroupIds = Object.keys(modGroups);

  const linksByProduct = new Map<string, string[]>();
  for (const l of modLinks ?? []) {
    const pid = l.producto_id as string;
    const arr = linksByProduct.get(pid) ?? [];
    if (modGroups[l.group_id as string]) arr.push(l.group_id as string);
    linksByProduct.set(pid, arr);
  }
  // Groups in their own order (required «Leche» before «Tamaño» / «Sabor extra»), not link order.
  const groupRank = new Map(modGroupsList.map((g, i) => [g.id, i]));
  for (const arr of linksByProduct.values()) arr.sort((a, b) => (groupRank.get(a) ?? 0) - (groupRank.get(b) ?? 0));
  const noMappings = (modLinks ?? []).length === 0;

  // ── products → menu items ─────────────────────────────────────────────────
  const favSet = new Set((favorites ?? []).map((f) => f.producto_id));
  const usedTopLevel = new Set<string>();
  let hasUncategorized = false;

  const menu: PosMenuItem[] = ((productos ?? []) as Array<{
    id: string;
    category_id: string | null;
    name: string;
    description: string | null;
    sku: string;
    price_cop: number;
    stock_status: "ok" | "bajo" | "sin";
    image_url: string | null;
    preparacion: string | null;
    recomendacion: string | null;
    capas: unknown;
    referencia_visual: string | null;
  }>).map((p) => {
    const own = p.category_id ? catById.get(p.category_id) ?? null : null;
    const top = topLevelOf(p.category_id);
    let catId: string;
    let sub: string;
    if (top) {
      catId = top.id;
      sub = own && own.id !== top.id ? own.label : "";
      usedTopLevel.add(top.id);
    } else {
      catId = "otros";
      sub = "";
      hasUncategorized = true;
    }
    const mods = noMappings
      ? allGroupIds
      : linksByProduct.get(p.id) ?? [];
    // Cup label: prepared drinks only. A flagged category decides it; a
    // product with no category at all (the cold drinks) falls back to its
    // recipe, since anything with coffee in it is prepared at the bar.
    const coffeeG = coffeeGramsOf(recipeByProduct.get(p.id) ?? []);
    const printsLabel = p.category_id
      ? (own?.imprime_etiqueta ?? false) || (top?.imprime_etiqueta ?? false)
      : coffeeG > 0;
    // Ficha técnica por capas (0087): the 16 oz column and «sustituible»
    // come from the options this product takes.
    const fichaCapas = parseFichaCapas(p.capas);
    let capas: BloqueVista[] | null = null;
    let price16: number | null = null;
    if (fichaCapas) {
      const rows: OpcionRecetaRow[] = [];
      for (const gid of mods) {
        for (const o of modGroupsList.find((g) => g.id === gid)?.options ?? []) {
          if (esOpcion16(o.name)) price16 = p.price_cop + o.price_delta_cop;
          for (const r of optRows.get(o.id) ?? []) rows.push({ ...r, optionName: o.name });
        }
      }
      capas = armarFicha(fichaCapas, ingInfo, tam16DeOpciones(rows), sustituiblesDe(rows));
    }
    return {
      id: p.id,
      name: p.name,
      catId,
      sub,
      sku: p.sku,
      price: p.price_cop,
      gluten: true, // productos has no allergen column yet — assume contains.
      fav: favSet.has(p.id),
      stock: p.stock_status,
      mods,
      desc: p.description ?? "",
      printsLabel,
      empaque: own?.empaque ?? top?.empaque ?? null,
      spec: drinkSpec({ coffeeG, categoryLabel: own?.label ?? top?.label ?? null }),
      image: (p.image_url ?? "").trim() || null,
      prep: capas ? fichaATexto(capas).split("\n") : prepSteps(p.preparacion),
      capas,
      visual: (p.referencia_visual ?? "").trim() || null,
      price16,
      script: (p.recomendacion ?? "").trim() || null,
      recipe: (shownByProduct.get(p.id) ?? [])
        .sort((a, b) => a.position - b.position)
        .map(({ name, qty, unit, note }) => ({ name, qty, unit, note })),
    };
  });

  // Sections of a tab appear in the order the subcategories were given
  // (Caliente, Frío, Kombucha, Envasadas…), not in the order of the first
  // product name that happens to fall in each; within a section, by name.
  const subPos = new Map<string, number>();
  for (const p of productos ?? []) {
    const own = p.category_id ? catById.get(p.category_id) : null;
    subPos.set(p.id, own && own.parent_id ? own.position : -1);
  }
  menu.sort((a, b) => (subPos.get(a.id) ?? -1) - (subPos.get(b.id) ?? -1) || a.name.localeCompare(b.name, "es"));

  // ── combos → UI shape (regular total/saving precomputed by getCombosView) ──
  const combos: PosCombo[] = combosView.combos
    .filter((c) => c.active)
    .map((c) => ({
      id: c.id,
      name: c.name,
      items: c.items.map((it) => it.producto_id),
      price: c.price_cop,
      desc: c.description ?? c.items.map((it) => it.name).join(" + "),
      saving: c.saving,
    }));

  // ── tabs: Favoritos · real top-level cats (only those with products) · Combos
  const tabCats = cats
    .filter((c) => c.parent_id === null && usedTopLevel.has(c.id))
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ id: c.id, label: c.label }));

  const catalogCats = [
    { id: FAV_CAT, label: "Favoritos" },
    ...tabCats,
    ...(hasUncategorized ? [{ id: "otros", label: "Otros" }] : []),
    ...(combos.length ? [{ id: COMBO_CAT, label: "Combos" }] : []),
  ];

  const byId: Record<string, PosMenuItem> = {};
  for (const m of menu) byId[m.id] = m;
  const comboById: Record<string, PosCombo> = {};
  for (const c of combos) comboById[c.id] = c;
  const catLabel: Record<string, string> = {};
  for (const c of catalogCats) catLabel[c.id] = c.label;

  const names = new Map(menu.map((m) => [m.id, m.name]));
  const org = (orgRow ?? {}) as Record<string, string | null | undefined>;
  const txt = (v: string | null | undefined) => (v ?? "").trim() || null;

  return {
    cats: catalogCats,
    menu,
    top: rankTopSellers(vendidas, names),
    combos,
    modGroups,
    byId,
    comboById,
    catLabel,
    orgName,
    instagram: ((orgRow as { instagram?: string | null } | null)?.instagram ?? "").replace(/^@/, "").trim() || null,
    sticker: ((orgRow as { sticker_url?: string | null } | null)?.sticker_url ?? "").trim() || null,
    cupArt: ((orgRow as { cup_url?: string | null } | null)?.cup_url ?? "").trim() || null,
    handArt: ((orgRow as { label_art_url?: string | null } | null)?.label_art_url ?? "").trim() || null,
    equipo,
    nombres,
    pairs: rankPairs(vendidas, names),
    pago: {
      transferenciaLlave: txt(org.transferencia_llave),
      transferenciaTitular: txt(org.transferencia_titular),
      datafonoLiquidacion: txt(org.datafono_liquidacion),
      domiciliarios: leerDomiciliarios(txt(org.domiciliarios)),
      direccionCafe:
        (((numeroRows ?? []) as { direccion: string | null; agente_activo: boolean | null }[])
          .sort((a, b) => Number(!!b.agente_activo) - Number(!!a.agente_activo))
          .find((r) => r.direccion?.trim())?.direccion ?? "").trim() || null,
    },
    recibo: { encabezado: txt(org.recibo_encabezado), pie: txt(org.recibo_pie), logo: txt(org.recibo_logo_url), nombre: txt(org.recibo_nombre) },
  };
}

/**
 * Product lines rung up in the last TOP_SELLERS_DAYS days, for Más vendidos.
 * Merged orders are cancelled in favour of their target, so skipping
 * cancelled ones counts every sale once.
 */
async function getVendidas(supabase: SupabaseClient, organizationId: string): Promise<SoldLine[]> {
  const desde = new Date(Date.now() - TOP_SELLERS_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("ordenes")
    .select("id, created_at, orden_items(producto_id, qty)")
    .eq("organization_id", organizationId)
    .neq("status", "cancelada")
    .gte("created_at", desde)
    .limit(10000);
  if (error) {
    console.error("[getVendidas]", error);
    return [];
  }
  return (data ?? []).flatMap((o) =>
    ((o.orden_items as { producto_id: string | null; qty: number }[] | null) ?? []).map((i) => ({
      productoId: i.producto_id,
      qty: Number(i.qty),
      at: o.created_at as string,
      ordenId: o.id as string,
    })),
  );
}

/** Names written on the orders of the last 120 days, ranked (lib/pos/nombres.ts). */
async function getNombres(supabase: SupabaseClient, organizationId: string): Promise<NombreFrecuente[]> {
  const desde = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("ordenes")
    .select("customer_names, customer_name, orden_items(customer_name)")
    .eq("organization_id", organizationId)
    .neq("status", "cancelada")
    .gte("created_at", desde)
    .limit(10000);
  if (error) {
    console.error("[getNombres]", error);
    return [];
  }
  return rankNombres((data ?? []).map((o) => ({
    nombres: [
      ...((o.customer_names as string[] | null) ?? []),
      ...(((o.orden_items as { customer_name: string | null }[] | null) ?? []).map((i) => i.customer_name)),
    ],
  })));
}

/**
 * Who can be on the bar: staff of the org with an active sede membership.
 * Read with the service role — a barista's RLS only shows their own
 * membership, and the register needs the whole team (names only).
 */
async function getEquipo(organizationId: string): Promise<PosBarista[]> {
  const admin = createSupabaseAdminClient();
  const { data: members, error } = await admin
    .from("organization_members")
    .select("user_id, profiles(full_name)")
    .eq("organization_id", organizationId)
    .eq("role", "staff");
  if (error) {
    console.error("[getEquipo]", error);
    return [];
  }
  const ids = (members ?? []).map((m) => m.user_id as string);
  if (!ids.length) return [];
  const { data: activos } = await admin.from("restaurant_members").select("user_id").in("user_id", ids).eq("active", true);
  const enSede = new Set((activos ?? []).map((r) => r.user_id as string));
  return (members ?? [])
    .filter((m) => enSede.has(m.user_id as string))
    .map((m) => {
      const p = (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles) as { full_name: string | null } | null;
      return { id: m.user_id as string, name: (p?.full_name ?? "").trim() || "Sin nombre" };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}
