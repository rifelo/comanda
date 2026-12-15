-- Ficha del cliente siempre al día, aunque el chat lo haya atendido el equipo:
-- antes de responder, lo que se habló en conversaciones anteriores que nadie
-- procesó (dirección, quién recibe, teléfono, qué pidió, cómo pagó…) se lee y
-- se guarda aquí. `contexto_hasta` = último mensaje ya leído; `reciente` = lo
-- último que pidió o acordó, en palabras, con su fecha en `reciente_at`.
alter table whatsapp_clientes
  add column if not exists contexto_hasta timestamptz,
  add column if not exists reciente text,
  add column if not exists reciente_at timestamptz;

notify pgrst, 'reload schema';
