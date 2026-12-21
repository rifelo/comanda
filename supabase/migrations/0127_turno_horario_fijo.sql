-- The hours of a closed turno stay as they were the day it was worked.
-- Pay is computed from the turno's schedule; reading it from the template
-- meant that moving the Noche from 19:30 to 20:00 on 16-dic also added half
-- an hour to the Noches of the 14 and 15. Now closing a turno copies the
-- schedule onto it, and editing the template only affects turnos not closed yet.
alter table public.shift_instances
  add column if not exists inicio time,
  add column if not exists fin time;

comment on column public.shift_instances.inicio is
  'Schedule the turno was worked with, copied from the template when it closes (null while open: use the template).';
comment on column public.shift_instances.fin is
  'See inicio.';

-- In the database, not in the app: turnos close from several places (tablet,
-- auto-close, scripts). coalesce keeps a value corrected by hand.
create or replace function public.fijar_horario_turno() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'closed' and (new.inicio is null or new.fin is null) then
    select coalesce(new.inicio, t.inicio), coalesce(new.fin, t.fin)
      into new.inicio, new.fin
      from public.checklist_templates t
     where t.id = new.template_id;
  end if;
  return new;
end $$;

drop trigger if exists fijar_horario_turno on public.shift_instances;
create trigger fijar_horario_turno
  before insert or update of status on public.shift_instances
  for each row execute function public.fijar_horario_turno();

-- Turnos closed so far: freeze the schedule their template has today.
update public.shift_instances s
   set inicio = t.inicio, fin = t.fin
  from public.checklist_templates t
 where t.id = s.template_id and s.status = 'closed' and (s.inicio is null or s.fin is null);

notify pgrst, 'reload schema';
