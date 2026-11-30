# Calificadores

Cada aserción de `expect` califica la respuesta de un trial y devuelve si aprueba, un puntaje
entre 0 y 1 y una razón legible ("esperaba `cuenta`, obtuvo `facturación`").

- Un trial aprueba si **todas** sus aserciones aprueban y la respuesta terminó normalmente. Un
  rechazo (`stop_reason: refusal`) o un corte por `max_tokens` nunca aprueban.
- El puntaje del trial es el promedio de los puntajes, ponderado por `weight` (por defecto 1).
  Sirve para comparar, no para aprobar.
- Cuando una aserción no se puede evaluar (un esquema inválido, un costo desconocido, un juez
  caído) queda como **no evaluable**: no aprueba, pero el reporte la distingue de un fallo real.

## Deterministas

Son funciones puras, sin red.

| Tipo               | Campos                                      | Aprueba si…                                                               |
| ------------------ | ------------------------------------------- | ------------------------------------------------------------------------- |
| `equals`           | `value`, `trim` (por defecto `true`)        | la respuesta es exactamente `value` (sin espacios alrededor si `trim`)    |
| `contains`         | `value` (texto o lista), `case_insensitive` | contiene **todos** los textos de `value`                                  |
| `not_contains`     | `value` (texto o lista), `case_insensitive` | no contiene **ninguno**                                                   |
| `regex`            | `pattern`, `flags` (opcional)               | la expresión coincide en algún lugar (usa `^…$` para toda la respuesta)   |
| `max_length`       | `chars` o `words` (uno de los dos)          | no pasa del largo indicado                                                |
| `json_valid`       | —                                           | la respuesta es JSON                                                      |
| `json_schema`      | `schema` (en línea o `file://`)             | el JSON cumple el JSON Schema (draft-07, con Ajv)                         |
| `json_path_equals` | `path`, `value`                             | el valor en `path` es igual a `value` (comparación profunda)              |
| `latency_below`    | `ms`                                        | la respuesta tardó menos de `ms` milisegundos                             |
| `cost_below`       | `usd`                                       | el trial costó menos de `usd` (no evaluable si el modelo no tiene precio) |

Detalles:

- Las aserciones JSON toleran que la respuesta venga dentro de un bloque ` ```json … ``` `.
- `path` separa los niveles con puntos y usa números para las listas: `items.0.cantidad`.
- `value` de `json_path_equals` puede ser texto, número, booleano, `null`, lista u objeto: el
  tipo cuenta (`29` no es igual a `"29"`).
- `contains` y `not_contains` informan el puntaje parcial (la proporción de textos encontrados o
  ausentes).
- `cost_below` y `latency_below` usan los valores de la respuesta original también cuando el
  trial vino de la caché de respuestas.

## `llm_judge`

Otro modelo, configurado en la sección `judge` de la suite, califica la respuesta según una
rúbrica:

```yaml
judge:
  model: claude-sonnet-5-5
  effort: low
cases:
  - id: resumen
    vars: { aviso: "…" }
    expect:
      - type: llm_judge
        rubric: "Menciona la fecha y el horario del corte, y no inventa datos."
        threshold: 0.7 # por defecto
```

- El juez recibe sus instrucciones, el system del prompt evaluado y la rúbrica (lo fijo, al
  principio y cacheable) y, al final, la entrada y la respuesta. **No ve qué modelo la
  generó.**
- Responde con salida estructurada: primero el razonamiento, después el puntaje (0 a 1) y el
  veredicto. Aprueba si `score ≥ threshold`.
- Si el juez falla, rechaza, se corta, devuelve JSON inválido o un puntaje fuera de rango, la
  aserción es **no evaluable**: nunca aprueba ni reprueba en silencio. Un error fatal del juez
  (un modelo inexistente, credenciales) detiene la corrida con código 4.
- El costo del juez se reporta aparte del costo del prompt.
- El juez no usa la caché de respuestas: vuelve a evaluar cada vez.

### Escribir buenas rúbricas

- Enumera los requisitos concretos ("menciona X", "la categoría es Y", "no afirma Z") en vez
  de pedir calidad en general.
- Di qué no debe hacer la respuesta, sobre todo inventar datos.
- Combina el juez con reglas deterministas baratas (`max_length`, `json_schema`) para lo que se
  puede verificar sin un modelo.
- Mide cuánto coincide el juez con tu criterio antes de confiar en él: `promptcheck calibrate`
  (ver el README, _Calibrar el juez_).
