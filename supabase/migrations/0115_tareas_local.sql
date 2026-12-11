-- Tareas del local por sección y estado (ya no por turno).
--
-- · checklist_templates.tipo: 'turno' (people + pay + caja) or 'local' — the
--   sede's own task list; its daily shift_instance is the «jornada», which also
--   stores the local's state of the day (alistamiento → abierto → último pedido
--   → cierre → cerrado).
-- · checklist_templates.maneja_caja: the turno answers for the drawer (arqueo,
--   relevo, base). Replaces the «auxiliar» name rule.
-- · sede_secciones: where a task is done (Máquina, Alimentos…), editable per sede.
-- · template_tasks.estado / seccion_id / archived_at.
-- · sede_presencias: who is in the local now (started with the Payo code and
--   not finished yet). Task ticks are signed by someone present; a presence
--   with no scheduled turno is an «extra» and is paid by real hours.
-- · restaurants.hora_abrir / hora_ultimo_pedido / hora_cierre: the clock
--   fallback for the local's state.

-- ---------- turnos ----------
alter table public.checklist_templates
  add column if not exists tipo text not null default 'turno',
  add column if not exists maneja_caja boolean not null default false;

alter table public.checklist_templates drop constraint if exists checklist_templates_tipo_check;
alter table public.checklist_templates
  add constraint checklist_templates_tipo_check check (tipo in ('turno', 'local'));

-- Paid turnos of 2 h or more that are not «auxiliar» hold the drawer today.
update public.checklist_templates
set maneja_caja = true
where tipo = 'turno'
  and cuenta_pago
  and name !~* 'auxiliar'
  and inicio is not null and fin is not null
  and (case when fin > inicio then extract(epoch from fin - inicio) else extract(epoch from fin - inicio) + 86400 end) >= 7200;

create unique index if not exists checklist_templates_un_local
  on public.checklist_templates (restaurant_id) where tipo = 'local';

-- ---------- secciones ----------
create table if not exists public.sede_secciones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  nombre text not null,
  orden int not null default 0,
  rol_sugerido text check (rol_sugerido is null or rol_sugerido in ('preparacion', 'servicio')),
  activo boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists sede_secciones_sede on public.sede_secciones (restaurant_id, orden);

alter table public.sede_secciones enable row level security;
drop policy if exists "secciones read visible" on public.sede_secciones;
create policy "secciones read visible" on public.sede_secciones for select
  using (restaurant_id in (select public.visible_restaurants()));
drop policy if exists "secciones admin write" on public.sede_secciones;
create policy "secciones admin write" on public.sede_secciones for all
  using (public.current_role() = 'admin' and organization_id = public.current_org())
  with check (public.current_role() = 'admin' and organization_id = public.current_org());

insert into public.sede_secciones (organization_id, restaurant_id, nombre, orden, rol_sugerido)
select r.organization_id, r.id, s.nombre, s.orden, s.rol
from public.restaurants r
cross join (values
  ('Máquina', 1, 'preparacion'),
  ('Alimentos', 2, 'preparacion'),
  ('Área de trabajo', 3, 'preparacion'),
  ('Punto de venta', 4, 'servicio'),
  ('Salón', 5, 'servicio'),
  ('Seguridad', 6, null),
  ('Caja', 7, null)
) as s(nombre, orden, rol)
where not exists (select 1 from public.sede_secciones x where x.restaurant_id = r.id);

-- ---------- tareas ----------
alter table public.template_tasks
  add column if not exists estado text,
  add column if not exists seccion_id uuid references public.sede_secciones(id) on delete set null,
  add column if not exists archived_at timestamptz;

alter table public.template_tasks drop constraint if exists template_tasks_estado_check;
alter table public.template_tasks
  add constraint template_tasks_estado_check
  check (estado is null or estado in ('alistamiento', 'abierto', 'ultimo_pedido', 'cierre', 'cambio_turno'));

alter table public.template_tasks drop constraint if exists template_tasks_vinculo_check;
alter table public.template_tasks
  add constraint template_tasks_vinculo_check
  check (vinculo is null or vinculo in ('verificar_insumos', 'arqueo_entrega', 'base_verificada'));

create index if not exists template_tasks_seccion on public.template_tasks (seccion_id);

-- ---------- jornada (the local template's daily instance) ----------
alter table public.shift_instances
  add column if not exists estado_local text,
  add column if not exists abierto_at timestamptz,
  add column if not exists abierto_by uuid references public.profiles(id) on delete set null,
  add column if not exists ultimo_pedido_at timestamptz,
  add column if not exists ultimo_pedido_by uuid references public.profiles(id) on delete set null,
  add column if not exists cierre_at timestamptz,
  add column if not exists cierre_by uuid references public.profiles(id) on delete set null,
  add column if not exists cerrado_at timestamptz,
  add column if not exists cerrado_by uuid references public.profiles(id) on delete set null,
  add column if not exists estado_auto jsonb not null default '{}'::jsonb;

alter table public.shift_instances drop constraint if exists shift_instances_estado_local_check;
alter table public.shift_instances
  add constraint shift_instances_estado_local_check
  check (estado_local is null or estado_local in ('alistamiento', 'abierto', 'ultimo_pedido', 'cierre', 'cerrado'));

-- ---------- horas de la sede ----------
alter table public.restaurants
  add column if not exists hora_abrir time,
  add column if not exists hora_ultimo_pedido time,
  add column if not exists hora_cierre time;

-- ---------- presencias ----------
create table if not exists public.sede_presencias (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  fecha date not null,
  llego_at timestamptz not null default now(),
  salio_at timestamptz,
  shift_instance_id uuid references public.shift_instances(id) on delete set null,
  extra boolean not null default false,
  salida_auto boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists sede_presencias_abiertas on public.sede_presencias (restaurant_id, fecha) where salio_at is null;
create index if not exists sede_presencias_persona on public.sede_presencias (profile_id, fecha desc);
-- One open presence per person and sede.
create unique index if not exists sede_presencias_una_abierta
  on public.sede_presencias (restaurant_id, profile_id) where salio_at is null;

alter table public.sede_presencias enable row level security;
drop policy if exists "presencias read" on public.sede_presencias;
create policy "presencias read" on public.sede_presencias for select
  using (
    organization_id = public.current_org()
    and (public.current_role() = 'admin' or profile_id = auth.uid())
  );

comment on table public.sede_presencias is
  'Who is in the local now: opened at «Empezar turno» (Payo code), closed at «Terminar turno». extra = no scheduled turno, paid by real hours. Service role writes.';
