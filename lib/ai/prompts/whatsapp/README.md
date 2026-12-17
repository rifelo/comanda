# Prompts del agente de WhatsApp

Todo lo que el agente sabe hacer está aquí, en texto. Para cambiar cómo atiende,
se edita un .md (no el código).

```
base.md        quién es, tono, contexto, flujo y reglas estrictas
glosario.md    palabras de nuestros clientes → qué significan
playbooks/     qué hacer en cada situación (un archivo por caso)
```

## Cómo lo recibe el agente
Con cada mensaje del cliente el sistema arma, en este orden:
1. `base.md` (con `{{nombre_local}}` reemplazado),
2. `# Glosario` + `glosario.md`,
3. `# Playbooks` + todos los playbooks, en orden de archivo,
4. «Lo que sabes del local» (dirección, horario, puntos cercanos, pagos, puntos Mi Pa'Yo), las lecciones nuevas aprobadas y el Menú, desde la base de datos,
5. la ficha del cliente y la hora en Yopal (aparte, sin caché).

Las partes 1–4 van en caché de Claude: cuestan poco aunque sean largas.

## Formato de un playbook
```
# Título
**Cuándo aplica:** …
**Qué hacer** (pasos numerados)
**Así suena** (ejemplo corto, con nombres y direcciones ficticios)
**Errores que ya tuvimos** (una línea por error real ya corregido)
```

## Después de editar
```
node scripts/agente-prompts.mjs     # regenera lib/ai/prompts/whatsapp.generated.ts
pnpm test                           # falla si olvidaste regenerar
pnpm eval:whatsapp                  # corre los casos reales (cuesta ~US$1–2)
```
Y sube `PROMPT_BASE` en `lib/whatsapp/aprendizajes.ts`, para que la revisión nocturna
compare las respuestas de antes y después.

## Lecciones de la revisión nocturna
La revisión de cada noche propone lecciones en /whatsapp/aprendizajes. Las aprobadas
entran como una sección aparte. De vez en cuando se pasan al playbook que les
corresponde («Errores que ya tuvimos») y se marcan como retiradas.

## Cuando algo sale mal en un chat real
Agrega un caso en `evals/whatsapp/casos/` (ver `evals/whatsapp/README.md`), corre
`pnpm eval:whatsapp`, arregla el playbook y vuelve a correrlo.

## Diferencias con la plantilla original
- «Descuento → pasar a humano» quedó como «descuento → cuéntale de los puntos Mi Pa'Yo»
  (así lo aprobó el dueño).
- «Máximo 3 frases» quedó como «1 a 3 burbujas cortas» (cada burbuja es un mensaje de WhatsApp).
- `escalate_to_human` se llama `pasar_a_humano`.
