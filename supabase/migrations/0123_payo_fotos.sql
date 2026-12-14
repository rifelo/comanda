-- =============================================================================
-- 0123 · Fotos en el chat de Payo (14-dic-2026)
-- =============================================================================
-- Un mensaje del chat puede traer fotos (p. ej. la factura y lo que llegó al
-- recibir un pedido). Se guardan en el bucket compras-fotos bajo
-- <org>/payo/<persona>/…; aquí van sus rutas, en orden.
-- Aditiva e idempotente.
-- =============================================================================
alter table asistente_mensajes add column if not exists adjuntos text[];
comment on column asistente_mensajes.adjuntos is 'Rutas de fotos (bucket compras-fotos) que la persona adjuntó al mensaje.';
