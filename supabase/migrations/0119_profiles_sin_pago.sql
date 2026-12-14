-- 0119 · People who work shifts but are not on the payroll (e.g. the owner's
-- staff account): no weekly receipt, no share of the team commission pool,
-- no «dinero acumulado». Set on Jesus Vallecilla's staff profile 2026-12-14.
alter table profiles add column if not exists sin_pago boolean not null default false;
update profiles set sin_pago = true where id = '13e51483-ed99-4386-8d78-1cb8068cb181';
