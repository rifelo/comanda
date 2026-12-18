-- A WhatsApp order waits one minute before the POS sees it (owner, 18-dic):
-- the agent no longer asks «Escríbenos listo», so the customer gets that
-- minute to change or cancel it. Each change while hidden restarts it.
alter table ordenes add column if not exists wa_visible_at timestamptz;

comment on column ordenes.wa_visible_at is
  'WhatsApp: when the order shows on the POS (created/changed + 1 minute). Null = visible already.';

notify pgrst, 'reload schema';
