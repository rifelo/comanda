-- 0116 · Each arqueo says what it was: the mini-arqueo at the cambio de turno
-- (everything stays in the drawer for the next turno) or the day's closing count.
alter table caja_cierres
  add column if not exists tipo text not null default 'cierre'
  check (tipo in ('entrega', 'cierre'));

-- Earlier counts: a hand-over left the whole drawer (base dejada = contado)
-- and another arqueo of the same sede and day followed it.
update caja_cierres c
set tipo = 'entrega'
from shift_instances si
where si.id = c.shift_instance_id
  and c.status <> 'rechazado'
  and c.base_dejada_cop = c.contado_cop
  and exists (
    select 1
    from caja_cierres c2
    join shift_instances s2 on s2.id = c2.shift_instance_id
    where c2.restaurant_id = c.restaurant_id
      and s2.date = si.date
      and c2.status <> 'rechazado'
      and c2.submitted_at > c.submitted_at
      and c2.shift_instance_id <> c.shift_instance_id
  );
