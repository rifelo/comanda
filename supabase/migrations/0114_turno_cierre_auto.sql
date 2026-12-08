-- Turnos the app closed by itself (nobody pressed «Entregar el turno» within
-- an hour of the end). The pay still goes to closed_by; Hoy shows the mark.
alter table public.shift_instances
  add column if not exists cierre_auto boolean not null default false;
