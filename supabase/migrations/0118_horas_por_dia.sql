-- 0118 · Sede hours per weekday. restaurants.hora_abrir / hora_ultimo_pedido /
-- hora_cierre stay the default; horas_por_dia overrides them for a weekday
-- (key = index 0 Monday … 6 Sunday), e.g. {"5": {"abrir": "08:00"}}: PAYO
-- opens at 8:00 on Saturdays since 2026-12-19.
alter table restaurants add column if not exists horas_por_dia jsonb not null default '{}'::jsonb;
