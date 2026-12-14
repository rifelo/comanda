# Recibir pedidos en Payo (módulo de IA)

## Qué pidió el dueño (14-dic-2026)
- La persona le escribe a Payo «llegó el pedido de …» y **adjunta fotos**. La IA **lee la factura** (productos, cantidades, precios, total) y propone la recepción. La persona solo confirma o corrige.
- Si llega algo que **no tenía pedido «Solicitado»**, Payo **crea la compra** del proveedor y la recibe en el mismo paso.
- El pago se registra **igual que en la tablet**: efectivo de la caja (queda salida de caja con su porqué), transferencia, ya lo pagó el dueño, o queda debiendo.
- Puede recibir **todo el equipo** desde su Payo, y la recepción queda a su nombre.

## Cómo se ve en Payo
1. «Llegó el pedido de Colanta». La persona toca 📷 y manda la foto de la factura y la de lo que llegó.
2. Payo busca el pedido por llegar de ese proveedor y lee la factura. Responde con un resumen:
   - lo pedido contra lo que dice la factura, línea por línea, con precio;
   - el total de la factura;
   - las diferencias marcadas: «pediste 6, llegaron 5», «producto nuevo: no está en inventario».
3. Pregunta lo que falta: «¿Cómo se pagó?», y «¿Cuántos llegaron de verdad?» cuando la foto no lo deja claro.
4. Muestra «¿Lo recibo así?». Solo con un «sí» explícito registra la recepción.
5. Confirma: «Recibí el pedido n.º 12 de Colanta: 5 bolsas de leche… Salida de caja $84.000».
- Sin pedido registrado: «No había pedido de Colanta por llegar. ¿Lo registro como compra nueva y lo recibo?»

## Diseño

### 1. Fotos en el chat de Payo
- Se agrega el botón 📷 en `app/turno/chat/chat-screen.tsx`, para hasta 3 fotos por mensaje.
- El celular las reduce a 1600 px en JPEG, igual que la tablet en Pedidos.
- Se suben a `compras-fotos/<org>/payo/<conversación>/<ts>.jpg` con una acción de servicio, que valida que la conversación sea de la persona.
- **Migración 0123:** `asistente_mensajes.adjuntos jsonb` (lista de rutas). El chat muestra las miniaturas.
- El mensaje con fotos va al modelo como bloques `image`, con una URL firmada de 10 minutos. Solo se mandan las fotos de los mensajes recientes; las rutas también van en texto («foto 1: …») para que las herramientas las usen.
- Un turno con fotos corre en el bucle de la app (`responderPayo`), no en la sesión de Consola. Así no hay que subir imágenes a la sesión de Consola.

### 2. Herramientas nuevas del agente (`lib/turnos-agente`)

| Herramienta | Qué hace |
|---|---|
| `pedidos_por_llegar` | Compras «pedido» de la organización: folio, proveedor, fecha esperada y líneas (insumo, unidad, pieza, cantidad pedida). |
| `buscar_insumos(texto, proveedor?)` | Busca entre los insumos por nombre (primero los del proveedor) y devuelve id, unidad, pieza y último costo. Sirve para emparejar cada renglón de la factura. |
| `buscar_proveedor(texto)` | Proveedores por nombre. |
| `recibir_pedido` (acción) | `{compra_id \| proveedor_id, lineas:[{item_id \| insumo_id, recibida, costo}], foto_recibido, foto_factura, factura_total, pago, nota, confirmado:true}`. Sin `compra_id`, primero crea la compra (como «Solicitado» desde Payo) y después la recibe. Queda marcada `[[hecho:…]]`, como las demás acciones. |

- Un producto de la factura que no está en inventario no se crea solo. Queda como línea sin insumo (nombre libre, como permite `compra_items.nombre`), y el dueño lo enlaza después en Compras.

### 3. Una sola lógica de recepción
- `recibirPedido` (`app/turno/pedidos/actions.ts`) pasa a `lib/compras/recibir.ts`, como `recibirCompra(ctx, datos)`. La usan la tablet y Payo.
- Hace lo mismo que hoy, en el mismo orden:
  - bloquea el pedido (pasa de «pedido» a «recibido»);
  - guarda las cantidades y los costos de cada línea;
  - registra los movimientos `import`;
  - actualiza el último costo y vuelve a calcular el costo de las recetas;
  - cierra los faltantes;
  - registra la salida de caja si se pagó con efectivo de la caja.
- Las fotos se aceptan desde la carpeta del pedido o desde la de la conversación de Payo de esa persona.

### 4. Reglas del agente (`reglas.ts`)
- Nueva sección «Recibir pedidos»:
  - siempre leer la factura;
  - nunca inventar cantidades;
  - preguntar cuando la foto no se lee;
  - mostrar el resumen y esperar un «sí» antes de `recibir_pedido`;
  - el pago se pregunta siempre;
  - «efectivo de la caja» solo si el pago salió del cajón.
- La descripción del agente de Consola (`herramientasAgente`) incluye las nuevas herramientas.

## Fases
1. Lógica compartida `recibirCompra` + test. La tablet sigue igual (e2e `.e2e/recepcion-caja.mjs` / pedidos).
2. Fotos en el chat de Payo (migración 0123 en dev) + envío de imágenes al modelo.
3. Herramientas y reglas + pruebas del agente con facturas reales de `Downloads` (dev).
4. e2e en dev:
   - pedido registrado → recibido con factura, salida de caja y stock;
   - compra sin pedido → creada y recibida;
   - «no» al resumen → no cambia nada.
5. Procedimientos: IN-04 (recepción por Payo) y AC-09 (fotos en Payo). Snapshot de «Ayuda».
6. Prod: migración 0123 con tu OK, merge a `main`.

## Costo
Leer una factura es una pregunta con 1–2 imágenes a Opus 5.5. Unos 3.000–5.000 tokens de entrada por foto, así que cada recepción cuesta pocos centavos de dólar.
