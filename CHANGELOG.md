# Changelog

Todos los cambios relevantes de este proyecto se documentan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el versionado,
[SemVer](https://semver.org/lang/es/).

## [0.2.0] - 2026-11-30

Juez LLM, prompt caching, matriz de modelos, costos y caché de respuestas.

### Agregado

- Aserción `llm_judge`: otro modelo califica la respuesta según una rúbrica, con salida
  estructurada (razonamiento, puntaje y veredicto) y umbral configurable. Un rechazo, un corte
  o un veredicto inválido del juez es "no evaluable", nunca un aprobado ni un fallo.
- Prompt caching efectivo: el primer trial de cada prefijo cacheable corre antes que el resto,
  para que los demás lean la caché en vez de pagar la escritura. El reporte muestra las
  lecturas y escrituras de caché y avisa si `cache_system` no tuvo efecto.
- Resumen por modelo de rechazos (por categoría), cortes por `max_tokens` (con la sugerencia de
  subir `defaults.max_tokens`) y errores del proveedor por tipo.
- El mismo modelo con distintos `effort` en una suite (`id@effort`); `--model` acepta el id o
  la etiqueta exacta.
- Matriz caso × modelo en el reporte cuando hay más de un modelo, y resumen de casos inestables.
- Tabla de precios fechada (`src/pricing/prices.ts`) y costo por trial y por llamada al juez,
  incluido el tramo de prompt largo de Claude Haiku 5.5. Un modelo sin precio tiene costo
  "desconocido", nunca 0. `cost_below` ya se evalúa.
- Caché de respuestas en `.promptcheck/cache/` (clave SHA-256 del pedido y el número de trial) y
  flag `--no-cache`. Las respuestas de la caché no suman tokens ni costo de la corrida.

### Cambiado

- Un error fatal del juez (por ejemplo, un `judge.model` inexistente) detiene la corrida con
  código de salida 4 en vez de dejar cada trial como "no evaluable".
- Los trials de un modelo con `effort` se identifican como `caso/modelo@effort/n`.
- La tabla del reporte agrega la columna de costo.

## [0.1.0] - 2026-11-28

Primera versión (MVP): corre suites contra la API de Claude con calificadores deterministas.

### Agregado

- Formato de suites en YAML validado con zod: modelos (con `effort`), `defaults`, prompt con
  `file://` y `{{variables}}`, casos, 11 tipos de aserción y umbrales. Los errores indican
  archivo, línea, columna y campo, y se reportan todos juntos.
- `AnthropicProvider` sobre el SDK oficial: prompt caching del system, `effort` vía
  `output_config`, `stop_reason` y categoría de rechazo, errores tipados clasificados en
  recuperables y fatales (incluido el tope de gasto).
- `FakeProvider` para probar sin red: reglas, secuencias por trial, rechazos, errores y caché
  simulada.
- Planner (caso × modelo × repetición, con id estable) y runner con concurrencia limitada que
  se detiene ante un error fatal.
- 10 calificadores deterministas: `equals`, `contains`, `not_contains`, `regex`, `max_length`,
  `json_valid`, `json_schema`, `json_path_equals`, `latency_below` y `cost_below`.
- Estadísticas por modelo: tasa de aprobación (promedio por caso), casos inestables, errores,
  tokens y latencia p50/p95.
- Comando `promptcheck run` con `--model`, `--case`, `--trials`, `--concurrency` y
  `--no-color`; reporte en la terminal y códigos de salida 0, 1, 2 y 4.
- CI con lint, tipos, pruebas con cobertura, build y gitleaks; Dependabot.

[0.2.0]: https://github.com/dglvz/promptcheck/releases/tag/v0.2.0
[0.1.0]: https://github.com/dglvz/promptcheck/releases/tag/v0.1.0
