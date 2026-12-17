# Evals del agente de WhatsApp

Casos sacados de chats reales que salieron mal (las lecciones de la revisión
nocturna y los casos revisados con el dueño). Cada caso es la conversación hasta
el mensaje conflictivo + qué hace una buena respuesta.

```
casos/<id>.json     un caso por archivo
menu.json           menú congelado (pnpm eval:whatsapp:menu lo refresca desde prod)
local.json          datos del local congelados (las llaves de pago son falsas)
resultados/         una corrida por archivo: <fecha>_<prompt_version>.json
```

## Correr
```
pnpm eval:whatsapp                                   todos, 3 veces cada uno, en Sonnet 5.5
EVAL_CASO=meno EVAL_VECES=1 pnpm eval:whatsapp        solo los que tengan «meno» en el id
EVAL_MODELO=claude-haiku-5-5 pnpm eval:whatsapp       otro modelo
```
Lee `ANTHROPIC_API_KEY` de `.env.local` y la base de `.env.neon.prod` (los busca hacia arriba desde la carpeta
actual; `EVAL_ENV_FILE` cambia la ruta). Corre el agente real (prompt, herramientas,
validación del pedido) con herramientas falsas: no toca la base de datos ni le escribe
a nadie. Cuesta más o menos US$1–2 por corrida completa: no está en `pnpm test`.

Un caso pasa si pasa en 2 de 3 corridas. Una corrida pasa si:
- llamó las herramientas de `debe_llamar` y ninguna de `no_debe_llamar`
  (`reaccionar:❤️` exige ese emoji),
- el texto tiene cada regex de `debe_contener` y ninguna de `no_debe_contener`,
- no pasa de `max_burbujas` (0 = solo una reacción),
- no usa lo prohibido siempre (¿ ¡ 🙌 «no te entendí» «no tengo información»…),
- y el juez (Haiku 5.5) dice que cumple el `criterio`.

## Agregar un caso
Cuando un chat real salga mal, copia uno parecido de `casos/` y cambia:
- `historial`: los mensajes hasta el que salió mal, con autor `cliente`, `agente` o `equipo`.
- `hora`: la hora en Yopal (decide si estamos abiertos).
- `ficha`: lo que sabíamos del cliente (`perfil`, `nombre`, `trato`, `entrega`, `preferencias`, `pedidos`…).
- `esperado`: qué debe hacer, con un `criterio` de una frase.

**Privacidad:** nombres, teléfonos y direcciones de clientes van cambiados por
ficticios (teléfono `300 000 0000`, «Calle 10 #5-20»). Los puntos del café
(la portería, la droguería) se quedan.
