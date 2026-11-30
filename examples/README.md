# Suites de ejemplo

Tres suites reales para ver promptcheck en acción y como punto de partida para las tuyas. Todas
fijan `effort: low` y dejan `max_tokens` con margen, porque los modelos 5.5 razonan antes de
responder y ese razonamiento cuenta para el tope.

| Suite                                                    | Qué prueba                                                      | Modelos                  | Llamadas         |
| -------------------------------------------------------- | --------------------------------------------------------------- | ------------------------ | ---------------- |
| [`clasificar-tickets/`](clasificar-tickets/tickets.yaml) | Clasificación en JSON, reglas de prioridad, prompt caching      | Haiku, Sonnet y Opus 5.5 | 8 × 3 × 3 = 72   |
| [`extraer-datos/`](extraer-datos/facturas.yaml)          | Extracción a JSON con esquema: fechas, monedas y montos locales | Haiku y Sonnet 5.5       | 4 × 2 × 3 = 24   |
| [`resumir/`](resumir/resumenes.yaml)                     | Resúmenes con juez LLM y límite de palabras; base para calibrar | Haiku y Sonnet 5.5       | 30 + 30 del juez |

## Cómo correrlas

Desde la raíz del repositorio, con `ANTHROPIC_API_KEY` en el entorno:

```bash
promptcheck run examples/ --dry-run          # estima el costo sin generar respuestas
promptcheck run examples/ --max-cost 1       # corre las tres con un tope de US$1
promptcheck run examples/clasificar-tickets  # o una sola
```

Cada suite debería costar unos centavos de dólar. Confírmalo con `--dry-run` antes de correr:
los precios y el tokenizador cambian entre modelos. La caché de respuestas hace que repetir una
corrida sin cambiar el prompt no vuelva a cobrar.

## Qué mirar en cada una

**`clasificar-tickets/`**: el system prompt vive en `prompts/clasificador.md` y pasa del mínimo
cacheable (512 tokens), así que con `cache_system: true` el primer trial de cada modelo escribe
la caché y el resto la lee. Compara la columna _Caché (lect/escr)_ y el costo con una corrida
con `cache_system: false`. Los casos `pago-no-reconocido` y `varios-problemas` prueban reglas
del prompt que un modelo puede pasar por alto, y `app-se-cierra` (en mayúsculas) prueba que el
enojo no se confunda con urgencia.

**`extraer-datos/`**: el JSON Schema en `schemas/factura.json` exige números de verdad (no
`"1.149,50"`), fechas `AAAA-MM-DD` y monedas ISO. El caso `sin-detalle` verifica que el modelo
no invente ítems cuando la factura no los trae.

**`resumir/`**: cada caso combina `max_length` (barato y determinista) con `llm_judge`, que
evalúa una rúbrica con los datos que el resumen debe conservar y lo que no debe inventar. Con
30 calificaciones del juez es la suite para medir cuánto se puede confiar en él:

```bash
promptcheck run examples/resumir
promptcheck calibrate export      # escribe calibration.yaml con 25 respuestas
# etiqueta cada respuesta con human: pass|fail
promptcheck calibrate compare
```
