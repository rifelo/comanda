-- Dueño 14-dic-2026: la base de caja pasa de $350.000 a $300.000.
alter table organizations alter column base_caja_cop set default 300000;
update organizations set base_caja_cop = 300000 where base_caja_cop = 350000;
