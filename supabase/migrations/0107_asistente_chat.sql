-- «Ayuda» (team app /turno/ayuda): a ChatGPT-style chat where each barista asks
-- how to do something and Claude answers from the café's procedures (Drive ›
-- Procesos, snapshotted in lib/asistente/conocimiento) and the live recipes.
-- Each person keeps their own conversations, like a profile in ChatGPT.
create table if not exists asistente_conversaciones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  profile_id uuid not null,
  titulo text not null default 'Nueva conversación',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists asistente_conversaciones_persona_idx
  on asistente_conversaciones (organization_id, profile_id, updated_at desc);

create table if not exists asistente_mensajes (
  id uuid primary key default gen_random_uuid(),
  conversacion_id uuid not null references asistente_conversaciones(id) on delete cascade,
  rol text not null check (rol in ('user', 'assistant')),
  contenido text not null,
  created_at timestamptz not null default now(),
  -- 1 = useful, -1 = wrong/unhelpful (thumbs on the answer); null = not rated.
  util smallint check (util in (-1, 1))
);

create index if not exists asistente_mensajes_conv_idx on asistente_mensajes (conversacion_id, created_at);

alter table asistente_conversaciones enable row level security;
alter table asistente_mensajes enable row level security;

comment on table asistente_conversaciones is
  'One chat of one person in «Ayuda» (/turno/ayuda). Written with the service role only, always filtered by organization_id + profile_id.';
comment on table asistente_mensajes is
  'Messages of an «Ayuda» chat: the barista''s question (user) and Claude''s answer (assistant), with an optional thumbs rating.';
