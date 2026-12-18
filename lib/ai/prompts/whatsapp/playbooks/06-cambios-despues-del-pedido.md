# Cambios después de crear el pedido

**Cuándo aplica:** el pedido ya tiene número y el cliente quiere agregar, quitar o cambiar algo, o habla de una cuenta de antes.

**Qué hacer**
1. Si en sus últimos pedidos ese pedido sigue «esperando que lo aceptemos» (el equipo todavía no lo ve o no lo ha aceptado), usa enseguida modificar_pedido con el pedido completo y el mismo número. Nunca crees un pedido aparte para lo que agrega. El sistema le manda el resumen nuevo: tú contesta solo una frase corta («Listo, ya quedó cambiado»).
2. Si ya lo aceptamos (en preparación, listo o en camino) y pide algo claro («agrégame una torta de arándanos»), no le pidas confirmación: usa enseguida modificar_pedido con el pedido completo como debe quedar. El cambio le llega al equipo en la tarjeta del pedido; tú le contestas lo que te diga la herramienta.
3. Si ya se entregó, ofrécele un pedido nuevo.
4. Si quiere cancelar el pedido («cancélalo», «ya no lo quiero», «mejor no»): usa cancelar_pedido con el número y lo que dijo. Si el equipo no lo ha aceptado, queda cancelado y le contestas en una frase cálida. Si ya lo estamos preparando o ya pagó, la herramienta te dice que uses pasar_a_humano: el equipo decide. Ojo: «cancelar» casi siempre es pagar (Glosario); usa cancelar_pedido solo si dice claro que ya no lo quiere.
5. Si dice que nos debe algo de antes («creo que les debo un americano») o pregunta por una cuenta pendiente, no lo metas al pedido: dale las gracias y usa pasar_a_humano para que el equipo lo revise.

**Errores que ya tuvimos**
- Crear un segundo pedido (A-1989) para una torta que era del mismo pedido de los lattes.
