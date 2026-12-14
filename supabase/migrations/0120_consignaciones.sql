-- 0120 · Consignaciones: the barista admin deposits the day-close «sobres»
-- (caja_cierres tipo 'cierre': contado − base) into the Nequi through a
-- Bancolombia corresponsal, numbered per org (the café's paper series ended
-- at #5, so the app starts at #6). Each sobre is linked to the consignación
-- that took it, so a sobre is never deposited twice.

create table if not exists consignaciones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  numero integer not null,
  sobres_cop integer not null,
  monto_cop integer not null check (monto_cop > 0),
  destino text not null default 'Nequi 310 605 9758',
  donde text not null default 'Corresponsal Bancario Bancolombia',
  foto_path text,
  nota text,
  hecha_por uuid references profiles(id),
  hecha_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id, numero)
);

alter table caja_cierres add column if not exists consignacion_id uuid references consignaciones(id) on delete set null;
create index if not exists caja_cierres_consignacion_idx on caja_cierres(consignacion_id);

alter table consignaciones enable row level security;
drop policy if exists consignaciones_admin on consignaciones;
create policy consignaciones_admin on consignaciones for all
  using (public.current_role() = 'admin' and organization_id = public.current_org())
  with check (public.current_role() = 'admin' and organization_id = public.current_org());

comment on table consignaciones is 'Deposits of the day-close sobres (Nequi via Bancolombia corresponsal), numbered per org from #6.';
comment on column caja_cierres.consignacion_id is 'The consignación that deposited this close''s sobre (contado − base_dejada).';
