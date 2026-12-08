-- Weekly pay receipts (one PDF per barista, every Monday for the week
-- before, Monday → Sunday) and salary advances deducted from them.
--
-- · barista_adelantos: money the owner already gave a barista. It is deducted
--   from the next receipt generated after `fecha`; `comprobante_id` marks it
--   as deducted (null = still pending).
-- · barista_comprobantes: one row per person and week with the totals and the
--   PDF path in the private bucket «pagos-comprobantes» (Supabase Storage).
--   The owner sees them in Equipo › Pagos; each barista sees their own in Payo.

create table if not exists barista_comprobantes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id uuid references restaurants(id) on delete set null,
  profile_id uuid not null references profiles(id) on delete cascade,
  semana_inicio date not null check (extract(isodow from semana_inicio) = 1),
  turnos integer not null default 0,
  horas numeric(8,2) not null default 0,
  tarifa_cop integer not null,
  bruto_cop integer not null default 0,
  adelantos_cop integer not null default 0,
  neto_cop integer not null default 0,
  detalle jsonb not null default '{}'::jsonb,
  pdf_path text,
  visto_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, profile_id, semana_inicio)
);

create index if not exists barista_comprobantes_semana_idx on barista_comprobantes (organization_id, semana_inicio desc);

create table if not exists barista_adelantos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  profile_id uuid not null references profiles(id) on delete cascade,
  monto_cop integer not null check (monto_cop > 0),
  concepto text not null default 'Adelanto de nómina',
  fecha date not null,
  comprobante_id uuid references barista_comprobantes(id) on delete set null,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists barista_adelantos_pendientes_idx on barista_adelantos (organization_id, profile_id) where comprobante_id is null;

alter table barista_comprobantes enable row level security;
alter table barista_adelantos enable row level security;

-- Writes go through the service role; org admins may read (/hoy «Por atender»).
drop policy if exists "barista_comprobantes admin read" on barista_comprobantes;
create policy "barista_comprobantes admin read" on barista_comprobantes for select
  using (organization_id = public.current_org() and public.current_role() = 'admin');
drop policy if exists "barista_adelantos admin read" on barista_adelantos;
create policy "barista_adelantos admin read" on barista_adelantos for select
  using (organization_id = public.current_org() and public.current_role() = 'admin');

comment on table barista_comprobantes is
  'Weekly pay receipt per barista (closed cuenta_pago turnos of the week × tarifa − adelantos). PDF in bucket pagos-comprobantes. Service role writes; org admins read.';
comment on table barista_adelantos is
  'Salary advance; deducted from the first weekly receipt generated after it (comprobante_id set then). Service role writes; org admins read.';
