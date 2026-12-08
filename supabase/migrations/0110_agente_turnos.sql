-- «PA'YO · Turnos»: Payo (payo.co-manda.com) pasa a ser un agente de la Consola
-- que aprende cada noche con aprobación del dueño, recibe 👍/👎 de los baristas,
-- conoce la disponibilidad de cada uno, propone el horario y persigue huecos.

-- 1. Las lecciones y revisiones ahora son de un agente: 'whatsapp' o 'turnos'.
alter table agente_lecciones  add column if not exists agente text not null default 'whatsapp';
alter table agente_revisiones add column if not exists agente text not null default 'whatsapp';
alter table agente_lecciones  drop constraint if exists agente_lecciones_agente_check;
alter table agente_lecciones  add constraint agente_lecciones_agente_check check (agente in ('whatsapp', 'turnos'));
alter table agente_revisiones drop constraint if exists agente_revisiones_agente_check;
alter table agente_revisiones add constraint agente_revisiones_agente_check check (agente in ('whatsapp', 'turnos'));
alter table agente_revisiones drop constraint if exists agente_revisiones_organization_id_fecha_key;
create unique index if not exists agente_revisiones_org_agente_fecha on agente_revisiones (organization_id, agente, fecha);
create index if not exists agente_lecciones_agente_idx on agente_lecciones (organization_id, agente, estado, created_at desc);

-- 2. Chat de Payo: versión del prompt de cada respuesta, nota del 👎 y sesión de la Consola.
alter table asistente_mensajes      add column if not exists prompt_version text;
alter table asistente_mensajes      add column if not exists nota text;
alter table asistente_conversaciones add column if not exists agente_sesion_id text;
alter table asistente_conversaciones add column if not exists agente_sesion_at timestamptz;

-- 3. Disponibilidad de cada barista por día de la semana (0 = lunes). Sin fila = puede todo el día.
--    desde/hasta null = no puede ese día.
create table if not exists turno_disponibilidad (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id   uuid not null references restaurants(id) on delete cascade,
  profile_id      uuid not null references profiles(id) on delete cascade,
  dia_idx         smallint not null check (dia_idx between 0 and 6),
  desde           time,
  hasta           time,
  nota            text,
  updated_at      timestamptz not null default now(),
  unique (restaurant_id, profile_id, dia_idx)
);

-- 4. Propuestas de horario que arma Payo; el dueño las usa o descarta en Equipo › Horario.
create table if not exists horario_propuestas (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id   uuid not null references restaurants(id) on delete cascade,
  week_start      date not null,
  celdas          jsonb not null default '[]'::jsonb,   -- [{template_id, dia_idx, member_id}]
  motivo          text,
  avisos          jsonb not null default '[]'::jsonb,   -- celdas que no pudo llenar, horas por persona…
  estado          text not null default 'propuesta' check (estado in ('propuesta', 'usada', 'descartada')),
  decidida_at     timestamptz,
  created_at      timestamptz not null default now()
);
create index if not exists horario_propuestas_idx on horario_propuestas (restaurant_id, week_start, created_at desc);

alter table turno_disponibilidad enable row level security;
alter table horario_propuestas   enable row level security;
drop policy if exists "turno_disponibilidad read org" on turno_disponibilidad;
create policy "turno_disponibilidad read org" on turno_disponibilidad for select using (organization_id = public.current_org());
drop policy if exists "horario_propuestas admin" on horario_propuestas;
create policy "horario_propuestas admin" on horario_propuestas for all
  using (organization_id = public.current_org() and public.current_role() = 'admin')
  with check (organization_id = public.current_org() and public.current_role() = 'admin');

-- 5. Tomar un turno que no tiene persona (hueco). Mismas reglas que aceptar_reemplazo (0109):
--    no empezó (hora de la sede), sigue vacío, y quien lo toma no tiene otro turno pagado que se cruce.
create or replace function public.tomar_turno_libre(p_restaurant uuid, p_fecha date, p_template uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tpl     checklist_templates%rowtype;
  v_tz      text;
  v_ahora   timestamp;
  v_week    date := p_fecha - ((extract(isodow from p_fecha)::int) - 1);
  v_dia     int  := extract(isodow from p_fecha)::int - 1;
  v_quien   uuid;
  v_choca   text;
begin
  select * into v_tpl from checklist_templates where id = p_template and restaurant_id = p_restaurant;
  if not found then raise exception 'Ese turno no existe.'; end if;
  if v_tpl.cuenta_pago is false then raise exception 'Ese no es un turno de trabajo.'; end if;
  if v_tpl.dias is not null and v_tpl.dias[v_dia + 1] is false then raise exception 'Ese turno no se trabaja ese día.'; end if;

  select coalesce(r.timezone, 'America/Bogota') into v_tz from restaurants r where r.id = p_restaurant;
  v_ahora := (now() at time zone v_tz);
  if (p_fecha + v_tpl.inicio) <= v_ahora then raise exception 'Ese turno ya empezó; habla con el administrador.'; end if;

  select w.member_id into v_quien from weekly_assignments w
   where w.restaurant_id = p_restaurant and w.week_start = v_week and w.template_id = p_template and w.dia_idx = v_dia
   for update;
  if v_quien is not null then raise exception 'Ese turno ya tiene persona.'; end if;

  select t.name into v_choca
    from weekly_assignments w
    join checklist_templates t on t.id = w.template_id
   where w.restaurant_id = p_restaurant and w.member_id = p_actor and t.cuenta_pago is not false
     and turno_rango(w.week_start + w.dia_idx, t.inicio, t.fin) && turno_rango(p_fecha, v_tpl.inicio, v_tpl.fin)
   limit 1;
  if v_choca is not null then raise exception 'Ese día ya tienes el turno %, se cruza.', v_choca; end if;

  insert into weekly_assignments (restaurant_id, week_start, template_id, dia_idx, puesto_id, member_id)
  values (p_restaurant, v_week, p_template, v_dia, null, p_actor)
  on conflict on constraint weekly_assignments_cell_key do update set member_id = excluded.member_id
    where weekly_assignments.member_id is null;
  if not found then raise exception 'Ese turno ya tiene persona.'; end if;

  insert into restaurant_members (user_id, restaurant_id) values (p_actor, p_restaurant)
  on conflict (user_id, restaurant_id) do nothing;
end;
$$;
revoke all on function public.tomar_turno_libre(uuid, date, uuid, uuid) from public;
