-- How a WhatsApp customer pays (owner, 17-dic): after the order is confirmed
-- the agent sends the transfer keys; if the customer says cash / on receipt,
-- the order is marked «efectivo» and nobody asks or chases a transfer again.
alter table ordenes add column if not exists wa_pago text
  check (wa_pago in ('transferencia', 'efectivo'));

comment on column ordenes.wa_pago is
  'WhatsApp orders: how the customer said they pay (transferencia = keys sent; efectivo = cash on receipt, no transfer chased). null = not said / not WhatsApp.';

notify pgrst, 'reload schema';
