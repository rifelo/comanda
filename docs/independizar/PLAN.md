# Turnos, Tareas y Caja: tres herramientas independientes en la tablet

## Decisiones del dueño (12-dic-2026)
- **Turno y caja:** «Terminar turno» se puede tocar siempre. Si la persona tiene la caja y no ha contado, la tablet avisa «Falta el arqueo» y le llega al dueño, pero no bloquea. **Caja nunca cierra turnos.**
- **Arqueo:** cada conteo es un evento de la caja, a nombre de **quien cuenta, con su código de Payo**. Quien cuenta elige «Cambio de turno» o «Cierre del día». Puede haber los conteos que hagan falta, y cada uno cuenta desde el anterior.
- **Recorridos:** «Abrir el turno» y «Cerrar el turno» se quitan. Cada cosa vive en su herramienta, y «Hoy» solo muestra lo que falta y lleva ahí.

## Qué hace cada herramienta (después)
| Herramienta | Responde a | Guarda | Ya no hace |
|---|---|---|---|
| **Turnos** | ¿Quién está y cuántas horas trabajó? | Llegada y salida con código (`sede_presencias`), turno cerrado a su nombre, pago | Esperar la entrega de caja, exigir arqueo, abrir el local |
| **Tareas** | ¿Qué hay que hacer ahora en el local? | Tareas por estado y sección, firmadas por quien las hizo | Depender del turno, cerrarse con el turno |
| **Caja** | ¿Cuánta plata hay y quién la contó? | Conteos (`caja_cierres`), base, entradas y salidas | Cerrar turnos, depender del turno elegido, un conteo por turno |

**Lo único compartido** es saber quién está en el local (presencias). Tareas lo usa para «¿Quién la hizo?» y Caja para sugerir quién cuenta. Ninguna herramienta escribe en las otras.

## Dependencias que hoy hay que cortar
| Hoy | Dónde | Después |
|---|---|---|
| «Ya armé la base» / «Entregar la caja» cierran el turno y las presencias, y pasan el local a «Cerrado» | `app/turno/caja/actions.ts` `confirmarBaseCaja` → `entregarTurno` | Solo confirman la base. El turno se termina en Turnos. «Cerrado» se marca con el botón del local, o solo al guardar un «Cierre del día» |
| El arqueo se elige por turno, un solo arqueo por turno, ventana desde la primera tarea marcada | `lib/caja/turno.ts`, `lib/caja/estado.ts`, `lib/caja/cierres.ts` `crearCierre` | Ventana = del último conteo de la sede hasta ahora. Sin turno (`shift_instance_id` null). Sin límite de conteos |
| El arqueo queda a nombre de la persona del turno | `responsableDelTurno` (`lib/caja/cierres.ts`) | Quien cuenta, con su código |
| La Noche no puede empezar hasta que el Matutino entregue la caja («Espera la entrega») | `lib/turno/llegada.ts` `relevoPendiente`, `app/turno/equipo/actions.ts:224` | Empieza con su código. Caja muestra «Recibe la caja» como pendiente |
| «Terminar turno» en el relevo exige el mini-arqueo | `app/turno/equipo/actions.ts:224` | Aviso «Falta el arqueo», y el turno se termina igual. Al dueño le llega en /hoy «Por atender» |
| El cierre automático paga a quien contó el arqueo | `lib/turno/cierre-auto.ts` `decidirCierre`, `lib/turno/entrega.ts` | Paga a quien abrió o a quien llegó con código, sin mirar Caja |
| El local pasa a «Abierto» al terminar «Abrir el turno» | `app/turno/actions.ts` `abrirTurnoAs` | El botón «Abrir al público» de la barra del local, que ya existe, o la hora de respaldo |
| El conteo de inventario se exige dentro de «Abrir el turno» | `app/turno/abrir/abrir-step.tsx` | Lo exige «Abrir al público» («Falta contar 3 insumos»), con el atajo «Lo conté yo» del admin |
| Tareas «Mini-arqueo» y «Base verificada» se marcan desde el arqueo del turno que sale | `lib/turno/vinculos.ts` `estadoRelevo` | Se marcan con el conteo «Cambio de turno» del día y con «Recibí la caja» |

## Caja por sí sola
- **Pantalla de inicio:**
  - «Debería haber» desde el último conteo.
  - Entradas y salidas.
  - Un solo botón **«Contar la caja»**.
  - Pendientes: «Recibe la caja» (falta validar la base) y «Falta el arqueo de cierre» (después de la hora de cierre).
- **Contar la caja:**
  1. ¿Quién cuenta? Se elige entre los presentes y se escribe el código de Payo.
  2. ¿Para qué? «Cambio de turno» (todo queda en el cajón), «Cierre del día» (base y entrega) o «Solo revisar» (nada sale).
  3. Conteo a ciegas, igual que hoy.
  4. Diferencia y explicación.
  5. Base, solo en el cierre.
- **Recibir la caja:** quien recibe cuenta a ciegas y escribe su código. Reemplaza «Validar la base» y es la tarea «Base verificada».
- **Base:** se arman primero las piezas pequeñas, como dice el texto de la pantalla; hoy se sugieren billetes grandes. Va con prueba unitaria en `lib/caja/base.ts`.
- **Datos (migración 0117):**
  - `caja_cierres.client_ref text unique`: evita guardar dos veces el mismo conteo, ahora que no hay índice por turno.
  - `caja_cierres.tipo` acepta `revision`.
  - `caja_cierres.recibida_by/at` + `recibida_denominaciones`: el conteo de quien recibe.
  - `shift_instance_id` deja de llenarse en conteos nuevos; los viejos no se tocan.
- **Reportes del dueño** (/caja, /hoy, /numeros): agrupan por día local de envío, como ya lo hace «Nuevo conteo». Muestran tipo, quién contó y quién recibió.

## Turnos por sí solo
- «Turnos de hoy» sigue igual: Empezar y Terminar con el código, «¿Cubres el turno…?», horas extra.
- **Se quita la espera del relevo.** La Noche empieza cuando llega.
- **Terminar turno:** si la persona fue la última que contó o recibió la caja y no hay conteo posterior, sale el aviso «Falta el arqueo: la caja queda sin contar». Se puede seguir igual. El dueño lo ve en /hoy.
- **Cierre automático:** decide solo con las presencias y quién abrió.
- **Pago:** sin cambios. Se paga a la persona que cerró el turno.

## Tareas por sí solas
- Siguen las tareas del local por estado y sección, con «¿Quién la hizo?» entre los presentes.
- **El estado del local cambia solo con los botones** de la barra («Abrir al público», «Último pedido», «Empezar cierre», «Cerrar el local») o con la hora de respaldo. Ninguna acción de Turnos o Caja lo mueve.
- «Cerrar el local» avisa, sin bloquear, si faltan tareas de cierre o el arqueo del día.
- «Abrir al público» exige el conteo de inventario del día, como hoy lo exige «Abrir el turno».

## «Hoy» y lo que se quita
- **«Hoy»:** tres tarjetas.
  - **Turnos:** quién está y quién falta.
  - **Tareas:** del estado actual, con las atrasadas.
  - **Caja:** «Debería haber» y los pendientes.
  - Cada tarjeta lleva a su herramienta.
- **Se eliminan** `/turno/abrir` y `/turno/cerrar`. Esas rutas redirigen a «Hoy». Se borran los enlaces en `hoy-screen.tsx`, `_components/equipo.tsx`, `chat-screen.tsx`, `conteo/*` e `inventario/verificar/verificar-screen.tsx`.
- **El recordatorio de la POS** sigue sonando por tareas atrasadas. «Falta entregar el turno» pasa a ser «Falta el arqueo de cierre».

## Fases (cada una en `dev`, con tsc, vitest y e2e en dev; a `main` con tu OK)
1. **Caja independiente.**
   - Migración 0117.
   - Pantalla y servidor: contar con código, tres tipos, recibir la caja, base con sencillo.
   - Ya no cierra turnos ni local.
   - Reportes.
   - Es la fase más grande y la que arregla los conteos cruzados de días.
2. **Turnos independiente.**
   - Sin espera de relevo y sin exigir arqueo.
   - Aviso «Falta el arqueo».
   - Cierre automático sin Caja.
3. **Tareas y estado del local.**
   - Botón «Cerrar el local».
   - Conteo de inventario en «Abrir al público».
   - Vínculos desde los conteos del día.
4. **Hoy y limpieza.**
   - Tarjetas de «Hoy».
   - Quitar `/turno/abrir` y `/turno/cerrar`.
   - Recordatorio de la POS.
5. **Procedimientos.** AC-02, AC-10, AC-12, IN-01 y AC-00 en Drive, más la Ayuda de la tablet.

**Orden de despliegue:** las fases 1 y 2 juntas, porque si Caja deja de cerrar turnos sin que Turnos deje de esperarla, el relevo se traba. Las fases 3 y 4 pueden ir después. Hay que desplegar antes de las 6:00 a. m. o después del cierre.

## Pruebas (e2e en dev, `.e2e/tmp/dia`)
1. Dos conteos el mismo día, por dos personas con código. El segundo cuenta desde el primero, y ninguno cierra un turno.
2. Relevo: la Noche empieza sin esperar. El Matutino termina sin arqueo → aviso, y el turno queda cerrado y pagado. Con «Cambio de turno» + «Recibir la caja», las dos tareas del relevo se marcan solas.
3. Cierre: «Cierre del día» con base de sencillo, y luego «Cerrar el local». Las tareas pendientes salen como aviso.
4. Arqueo tardío de anoche hecho a mediodía: queda como un conteo más y no bloquea el de la noche (el caso del 12-dic).
5. El cierre automático no mira Caja.
6. «Abrir al público» se niega si falta el conteo de inventario.
7. Reportes del dueño: /caja y /hoy muestran los conteos sin turno en su día local.

## Riesgos
- **Conteos de días anteriores:** quedan con turno; los reportes deben aceptar los dos casos.
- **Sin el bloqueo del relevo**, puede quedar la caja sin contar entre turnos. Se compensa con el aviso, «Por atender» y el recordatorio de la POS.
- **Pago del Matutino:** hoy puede depender de quién contó el arqueo (cierre automático). Después depende solo de las presencias. Hay que revisar los días de transición en el comprobante semanal.

## Estado (12-dic-2026, rama `dev`)
- **Hecho en dev, sin desplegar:** fases 1 y 2 completas, y de las fases 3 y 4 lo que dependía de ellas:
  - «Abrir al público» (pide el conteo de inventario) y «Cerrar el local» (solo avisa) en la barra del local.
  - Quitados `/turno/abrir` y `/turno/cerrar` (redirigen a «Hoy»), porque usaban la Caja vieja.
  - «Hoy» enlaza a Caja («Contar la caja», «Recibe la caja») y a Turnos.
- **Migración 0117** aplicada en dev. En prod falta la autorización del dueño; va **antes** del código.
- **Pendiente:** tarjetas completas de «Hoy» (fase 4), procedimientos (fase 5).
