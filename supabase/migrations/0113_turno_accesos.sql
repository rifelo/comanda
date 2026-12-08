-- «Llegué» with the Payo code: every attempt to sign in on the shop tablet
-- with the 4-digit code Payo shows on the barista's phone (lib/payo/codigo.ts).
--
-- · ok = true  → signed in; the first one of the day is the person's arrival.
-- · ok = false → wrong code; 5 in 10 minutes lock that person for a while.
-- · ventana: the minute the code belongs to. A code works once — the partial
--   unique index refuses a second sign-in with the same person + minute.

create table if not exists turno_accesos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  restaurant_id uuid references restaurants(id) on delete set null,
  profile_id uuid not null references profiles(id) on delete cascade,
  device_id uuid,
  ok boolean not null,
  ventana bigint,
  created_at timestamptz not null default now()
);

create unique index if not exists turno_accesos_codigo_una_vez
  on turno_accesos (profile_id, ventana) where ok;
create index if not exists turno_accesos_persona_reciente
  on turno_accesos (profile_id, created_at desc);
create index if not exists turno_accesos_sede_dia
  on turno_accesos (restaurant_id, created_at desc);

alter table turno_accesos enable row level security;
drop policy if exists "turno_accesos admin read" on turno_accesos;
create policy "turno_accesos admin read" on turno_accesos for select
  using (organization_id = public.current_org() and public.current_role() = 'admin');

comment on table turno_accesos is
  'Sign-ins on the shop tablet with the Payo code (4 digits, changes every minute). ok=true rows are arrivals; ok=false are wrong codes (rate limit). Service role writes; org admins read.';
