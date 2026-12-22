-- Supplier orders checked against the café's WhatsApp (owner, 22-dic).
--
-- Each order gets a code («261222-LGV»: the day it was armed + the supplier)
-- that goes in the message. The café's number runs on the Cloud API with the
-- WhatsApp Business app alongside (coexistence), so a message the owner sends
-- from the app arrives at the webhook as an echo: when it carries an order's
-- code, the order is marked as sent, with the message and the conversation.
-- The chat with the supplier from that moment on is the order's evidence.

alter table public.compras
  add column if not exists wa_codigo          text,
  add column if not exists wa_enviado_at      timestamptz,
  add column if not exists wa_mensaje_id      text,
  add column if not exists wa_conversacion_id uuid references public.whatsapp_conversaciones(id) on delete set null;

create index if not exists compras_wa_codigo_idx on public.compras (organization_id, wa_codigo) where wa_codigo is not null;

comment on column public.compras.wa_codigo is
  'Code in the WhatsApp message (AAMMDD-XXX, -2… when the same supplier gets two orders the same day).';
comment on column public.compras.wa_enviado_at is
  'When the order''s message was seen leaving the café''s WhatsApp (echo with its code). Null = not seen.';
comment on column public.compras.wa_conversacion_id is
  'Conversation with the supplier the message went to: its messages from wa_enviado_at on are the evidence.';

-- What goes at the top of every order (Ajustes › Sede).
alter table public.organizations
  add column if not exists pedido_direccion text,
  add column if not exists pedido_recibe    text;

comment on column public.organizations.pedido_direccion is 'Delivery address printed in supplier orders.';
comment on column public.organizations.pedido_recibe is 'Who receives supplier orders: «Nombre · teléfono».';

notify pgrst, 'reload schema';
