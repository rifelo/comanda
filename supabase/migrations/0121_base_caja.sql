-- Base de caja configurable (antes fija en el código: $200.000). Dueño 14-dic-2026: $350.000.
alter table organizations add column if not exists base_caja_cop integer not null default 350000
  check (base_caja_cop >= 0 and base_caja_cop <= 20000000);
comment on column organizations.base_caja_cop is 'Lo que cada «Cierre del día» deja en el cajón para el siguiente turno (COP). Lo que pasa de aquí va al sobre.';
