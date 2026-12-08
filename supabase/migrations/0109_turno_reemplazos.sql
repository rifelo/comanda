-- Payo (payo.co-manda.com): baristas ask for someone to cover one of their
-- turnos; any teammate who is free that day accepts and the weekly schedule
-- (weekly_assignments) moves to them right away — the owner only gets a notice.
-- Pay needs nothing: it follows who closes the turno («Entregar el turno»).
create table if not exists turno_reemplazos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  template_id uuid not null references checklist_templates(id) on delete cascade,
  fecha date not null,
  week_start date not null,
  dia_idx smallint not null check (dia_idx between 0 and 6),
  solicitante_id uuid not null references profiles(id) on delete cascade,
  motivo text not null default '',
  estado text not null default 'abierta' check (estado in ('abierta', 'aceptada', 'cancelada')),
  cubierto_por uuid references profiles(id) on delete set null,
  resuelta_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists turno_reemplazos_abierta_key
  on turno_reemplazos (restaurant_id, template_id, fecha) where estado = 'abierta';
create index if not exists turno_reemplazos_sede_idx on turno_reemplazos (restaurant_id, fecha desc);

alter table turno_reemplazos enable row level security;

comment on table turno_reemplazos is
  'Payo: «¿alguien me cubre?» requests. Accepting (aceptar_reemplazo) moves the weekly_assignments cell to the person who covers. Service role only.';

-- Payo keeps its own conversations apart from «Ayuda»/«Hoy».
alter table asistente_conversaciones add column if not exists canal text not null default 'ayuda';

-- Start/end of a turno on a date, as local timestamps (fin ≤ inicio runs past midnight).
create or replace function public.turno_rango(p_fecha date, p_inicio time, p_fin time)
returns tsrange
language sql
immutable
as $$
  select tsrange(p_fecha + p_inicio, case when p_fin <= p_inicio then p_fecha + 1 + p_fin else p_fecha + p_fin end, '[)');
$$;

-- Accept a request atomically: the cell must still be the requester's, the
-- turno must not have started, and the person covering must be free.
create or replace function public.aceptar_reemplazo(p_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req   turno_reemplazos%rowtype;
  v_tpl   checklist_templates%rowtype;
  v_tz    text;
  v_rango tsrange;
  v_cell  uuid;
  v_choca text;
begin
  select * into v_req from turno_reemplazos where id = p_id for update;
  if not found then raise exception 'La solicitud ya no existe.'; end if;
  if v_req.estado <> 'abierta' then raise exception 'Esa solicitud ya fue tomada o cancelada.'; end if;
  if v_req.solicitante_id = p_actor then raise exception 'No puedes cubrir tu propio turno.'; end if;

  select * into v_tpl from checklist_templates where id = v_req.template_id;
  select coalesce(timezone, 'America/Bogota') into v_tz from restaurants where id = v_req.restaurant_id;
  v_rango := turno_rango(v_req.fecha, v_tpl.inicio, v_tpl.fin);
  if lower(v_rango) <= (now() at time zone v_tz) then raise exception 'Ese turno ya empezó.'; end if;

  select member_id into v_cell from weekly_assignments
  where restaurant_id = v_req.restaurant_id and week_start = v_req.week_start
    and template_id = v_req.template_id and dia_idx = v_req.dia_idx
  for update;
  if v_cell is distinct from v_req.solicitante_id then
    raise exception 'El horario cambió: ese turno ya no está a nombre de quien pidió el reemplazo.';
  end if;

  -- The person covering can't already be on a paid turno that overlaps.
  select t.name into v_choca
  from weekly_assignments a
  join checklist_templates t on t.id = a.template_id
  cross join lateral (select a.week_start + a.dia_idx as f) d
  where a.restaurant_id = v_req.restaurant_id and a.member_id = p_actor
    and t.cuenta_pago and t.id <> v_req.template_id
    and d.f between v_req.fecha - 1 and v_req.fecha + 1
    and turno_rango(d.f, t.inicio, t.fin) && v_rango
  limit 1;
  if v_choca is not null then raise exception 'Ese día ya tienes el turno %, se cruza.', v_choca; end if;

  update weekly_assignments set member_id = p_actor
  where restaurant_id = v_req.restaurant_id and week_start = v_req.week_start
    and template_id = v_req.template_id and dia_idx = v_req.dia_idx;

  insert into restaurant_members (user_id, restaurant_id) values (p_actor, v_req.restaurant_id)
  on conflict (user_id, restaurant_id) do nothing;

  update turno_reemplazos set estado = 'aceptada', cubierto_por = p_actor, resuelta_at = now() where id = p_id;
end;
$$;

revoke execute on function public.aceptar_reemplazo(uuid, uuid) from public;

-- The owner sees them in /hoy «Por atender» (RLS client): read within the org.
drop policy if exists "turno_reemplazos read org" on turno_reemplazos;
create policy "turno_reemplazos read org" on turno_reemplazos for select
  using (organization_id = public.current_org());
