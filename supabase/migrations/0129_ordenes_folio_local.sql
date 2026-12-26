-- =============================================================================
-- 0129 · Número provisional impreso sin internet
-- =============================================================================
-- Sin conexión la caja imprime la comanda con un número provisional (L-3) y el
-- pedido recibe el suyo (A-1240) al sincronizar. Se guarda el provisional para
-- mostrar los dos en Pedidos y poder encontrar el papel.
-- Aditiva e idempotente. Aplicar ANTES de desplegar: Pedidos lee la columna.
-- =============================================================================
alter table ordenes add column if not exists folio_local text;

comment on column ordenes.folio_local is
  'Número provisional (L-n) con el que la caja imprimió la comanda sin internet. Null = se imprimió con su folio. No es único: cada equipo lleva su cuenta y empieza de 1 cada día.';

notify pgrst, 'reload schema';
