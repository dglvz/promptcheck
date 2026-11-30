# Diseño

Las decisiones de promptcheck y por qué. El criterio general: preferir lo simple y explícito,
y que cada número del reporte se pueda explicar.

## Arquitectura

Una corrida pasa por `config → planner → runner → provider → graders → stats → report`, todo
en `src/`.

| Módulo       | Qué hace                                                                      | E/S |
| ------------ | ----------------------------------------------------------------------------- | --- |
| `config/`    | Carga el YAML, resuelve `file://`, interpola `{{var}}` y valida con zod.      | no  |
| `planner/`   | Expande la suite en trials (caso × modelo × repetición) con un id estable.    | no  |
| `runner/`    | Ejecuta con concurrencia limitada, consulta la caché y lleva el gasto.        | sí  |
| `providers/` | `AnthropicProvider` (el único que llama a la API) y `FakeProvider` (pruebas). | sí  |
| `graders/`   | Un calificador por tipo de aserción; el juez recibe un `Provider` inyectado.  | no¹ |
| `pricing/`   | Tabla de precios fechada y cálculo de costo.                                  | no  |
| `cache/`     | Respuestas guardadas por hash en `.promptcheck/cache/`.                       | sí  |
| `stats/`     | Tasas, casos inestables, baseline, estimación y calibración.                  | no  |
| `report/`    | Terminal, JSON versionado, HTML autocontenido, resumen de GitHub.             | sí  |
| `cli/`       | Comandos, flags y códigos de salida.                                          | sí  |

¹ Los deterministas son puros; el juez llama al modelo a través del `Provider` que recibe.

Las funciones puras se prueban con tablas de casos. La E/S vive en los bordes y se inyecta
(proveedor, archivos, reloj, salida), así que la CLI entera se prueba con un `FakeProvider` y
archivos en memoria. Ninguna prueba llama a la API.

## Variabilidad

Un modelo no responde siempre igual, así que una sola corrida no dice si un prompt funciona.

- **Repeticiones en vez de temperatura.** Los modelos actuales no aceptan `temperature`; la
  variabilidad se mide corriendo cada caso `trials` veces.
- **Tasa por caso, después por modelo.** La tasa del modelo es el promedio de las tasas de sus
  casos: cada caso pesa igual, aunque tenga más trials o más aserciones.
- **Casos inestables.** Un caso que aprueba en unos trials y falla en otros se marca aparte:
  suele indicar un prompt ambiguo, no un modelo malo.
- **Regresión con tolerancia.** El CI falla si la tasa cae más de `max_regression`, no ante
  cualquier diferencia, y siempre si un caso pasó de aprobar en todo a fallar en todo.

## El juez

- **Salida estructurada con el razonamiento primero.** El modelo justifica antes de decidir el
  puntaje, y el formato se valida con zod.
- **`messages.create` en vez de `messages.parse()`.** `parse()` lanza si el JSON no cumple el
  esquema y se pierden el texto y el `usage` de una llamada ya pagada. promptcheck usa
  `zodOutputFormat` con `create` e interpreta la respuesta con el `parse` del mismo helper.
- **Nunca decide en silencio.** Un veredicto en el que no se puede confiar (error, rechazo,
  corte, JSON inválido) es "no evaluable", no un aprobado ni un fallo.
- **Ciego al modelo.** El juez no sabe qué modelo generó la respuesta.
- **Cacheable.** Lo fijo (instrucciones, system, rúbrica) va primero y marcado para el prompt
  caching; la respuesta, al final.
- **Calibración.** Un juez se equivoca; `promptcheck calibrate` mide la concordancia con
  etiquetas humanas (porcentaje, falsos positivos y negativos, kappa de Cohen) y recomienda
  revisar la rúbrica por debajo del 85 %.

## Sin fallbacks

La API puede responder con otro modelo si el pedido falla. promptcheck no lo hace: una
comparación entre modelos que en algunos trials usó un modelo distinto no compara nada. Si un
modelo no está disponible, el trial falla y se informa. `CompletionResult.model` guarda el
modelo que respondió de verdad, por si algún día se ofrece como opción explícita.

## Respuestas que no terminaron bien

`stop_reason` se revisa antes de leer el contenido. Un rechazo (`refusal`, con su categoría) o
un corte por `max_tokens` son resultados del trial, no errores genéricos: nunca aprueban y el
reporte los cuenta aparte, con la sugerencia de subir `max_tokens` cuando hay cortes.

## Errores

Los errores del SDK se clasifican por clase tipada (nunca por el texto del mensaje):

- **Recuperables** (límite de tasa, sobrecarga, conexión): el SDK reintenta; si sigue fallando,
  el trial queda con error y la corrida continúa.
- **Fatales** (credenciales, permisos, facturación, petición inválida, modelo inexistente):
  detienen la corrida con código 4, porque ningún trial siguiente va a funcionar.

## Costo

- **Una sola tabla de precios** (`src/pricing/prices.ts`), con la fecha en que se copiaron de
  la página oficial. El reporte muestra esa fecha.
- **Desconocido no es cero.** Un modelo sin precio tiene costo "desconocido"; `--max-cost` exige
  conocer todos los precios antes de empezar.
- **Prompt caching efectivo.** Una entrada de caché solo se puede leer después de que la
  primera respuesta que la escribe empezó a llegar. Por eso el primer trial de cada prefijo
  corre solo y los demás esperan; sin eso, los trials en paralelo pagarían todos la escritura.
- **Caché de respuestas.** Repetir una corrida sin cambiar el prompt no vuelve a cobrar: sirve
  para ajustar aserciones o rúbricas.

## Formatos versionados

`run.json`, el baseline y `calibration.yaml` tienen `formatVersion` y se validan con zod al
leerlos, porque pueden venir de otra versión o haberse editado a mano. `run.json` no guarda
estadísticas: se recalculan desde los resultados para que no puedan contradecirse.
