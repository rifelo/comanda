-- «Mis turnos» (barista) + «Pagos» (admin): each turno a person closes with
-- «Cerrar turno» earns its scheduled hours × the org's hourly rate; the total
-- keeps adding up until the owner marks it paid. Counting starts 2026-12-02.

-- Hourly pay for baristas (COP). PA'YO: $8.750 (owner, 2026-09-28).
alter table organizations
  add column if not exists tarifa_hora_cop integer not null default 8750 check (tarifa_hora_cop >= 0);

-- Task-only «turnos» (Mise en place, Regar las plantas…) are not paid shifts.
alter table checklist_templates
  add column if not exists cuenta_pago boolean not null default true;

update checklist_templates t
set cuenta_pago = false
from restaurants r
where r.id = t.restaurant_id
  and r.organization_id = 'b069847f-7fb9-4ddb-a85d-9707da9a03d7'
  and t.name in ('Mise en place', 'Sacar la basura · camión', 'Regar las plantas', 'Limpieza semanal máquina');

-- One payment = everything that person had accumulated up to `pagado_hasta`.
create table if not exists barista_pagos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  profile_id uuid not null references profiles(id) on delete cascade,
  monto_cop integer not null check (monto_cop >= 0),
  horas numeric(8,2) not null default 0,
  turnos integer not null default 0,
  pagado_hasta timestamptz not null,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists barista_pagos_persona_idx on barista_pagos (organization_id, profile_id, pagado_hasta desc);

alter table barista_pagos enable row level security;

comment on table barista_pagos is
  'Owner marked a barista paid: covers the turnos they closed up to pagado_hasta (monto = horas × tarifa at that moment). Service role only.';
comment on column checklist_templates.cuenta_pago is
  'false = task-only turno (Mise en place, Regar…): closing it earns no pay in «Mis turnos».';
