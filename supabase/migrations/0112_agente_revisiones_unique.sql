-- Apply TOGETHER with merging the «PA'YO · Turnos» agent to main (not before):
-- main's WhatsApp nightly review upserts on (organization_id, fecha) until then.
-- After it, a day can have one review per agent (whatsapp + turnos), keyed by
-- agente_revisiones_org_agente_fecha (0110).
alter table agente_revisiones drop constraint if exists agente_revisiones_organization_id_fecha_key;
