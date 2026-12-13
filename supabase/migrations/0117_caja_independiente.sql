-- 0117 · Caja on its own (docs/independizar/PLAN.md): a count is an event of
-- the drawer, signed by whoever counts with their Payo code, not «the arqueo
-- of a turno». New counts carry no shift_instance_id, so the one-per-turno
-- index no longer guards double sends: client_ref does.

alter table caja_cierres add column if not exists client_ref text;
create unique index if not exists caja_cierres_client_ref_key
  on caja_cierres(restaurant_id, client_ref) where client_ref is not null;

-- «Solo revisar»: a count in the middle of the day; nothing leaves the drawer.
alter table caja_cierres drop constraint if exists caja_cierres_tipo_check;
alter table caja_cierres add constraint caja_cierres_tipo_check
  check (tipo in ('entrega', 'cierre', 'revision'));

-- «Recibir la caja» is counted blind too: the pieces whoever received found.
alter table caja_cierres add column if not exists base_validada_denominaciones jsonb;

comment on column caja_cierres.client_ref is 'Id the tablet gives each count, so a resend (offline queue, double tap) is not stored twice.';
comment on column caja_cierres.base_validada_denominaciones is 'Pieces counted by whoever received the drawer («Recibir la caja»), blind.';
