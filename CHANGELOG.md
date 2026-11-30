# Changelog

Todos los cambios relevantes de este proyecto se documentan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el versionado,
[SemVer](https://semver.org/lang/es/).

## [0.3.0] - 2026-11-30

Control de gasto, reportes, baseline y modo CI, calibración del juez, `init` y ejemplos.

### Agregado

- `--max-cost <usd>`: suma el costo real de cada trial y de cada llamada al juez y, al llegar al
  tope, no lanza llamadas nuevas. Los trials restantes quedan omitidos, el reporte es parcial y
  la CLI sale con código 3. Exige conocer el precio de todos los modelos antes de empezar.
- `--dry-run`: estima el costo sin generar respuestas, contando los tokens de entrada con
  `messages.countTokens` (una vez por petición distinta) y tomando `max_tokens` como cota de la
  salida. Los trials que ya están en la caché no cuestan.
- Reportes en cada corrida, en `.promptcheck/last-run/` o en `--out`: `run.json` versionado y
  validado al leerlo, y `report.html` autocontenido con filtros por estado y búsqueda.
- Comando `promptcheck report <run.json>` para regenerar el HTML sin llamar a la API.
- Comando `promptcheck baseline save`: guarda las tasas por modelo y por caso en
  `.baseline/<suite>.json` junto a cada suite, sin prompts ni respuestas.
- `run --ci`: compara con el baseline, falla (código 1) si la tasa de un modelo cae más de
  `max_regression` o si un caso que aprobaba en todos sus trials ahora falla en todos, y escribe
  un resumen en `$GITHUB_STEP_SUMMARY`.
- Comando `promptcheck calibrate`: `export` saca una muestra balanceada de calificaciones del
  juez a `calibration.yaml` para etiquetarlas a mano, y `compare` reporta concordancia, falsos
  positivos y negativos y kappa de Cohen, con código 1 por debajo del 85 %.
- Comando `promptcheck init`: crea una suite de ejemplo, ignora `.promptcheck/` en git y agrega
  un workflow de GitHub Actions. Nunca sobrescribe archivos.
- GitHub Action compuesta de ejemplo en `action/action.yml`.
- Suites de ejemplo en `examples/`: clasificación de tickets (con prompt caching y tres
  modelos), extracción de facturas y resúmenes con juez LLM.
- Documentación en `docs/`: formato de las suites, calificadores, CI y diseño.
- Workflow de release: al empujar un tag `vX.Y.Z` publica en npm con provenance y crea el
  GitHub Release.

### Corregido

- Sin `ANTHROPIC_API_KEY`, la corrida se detiene con código 4 y un mensaje claro. Antes, cada
  trial fallaba con un error genérico y la CLI salía con 1. La key se lee solo de esa variable.
- La suite que crea `init` fija `effort: low` y deja `max_tokens: 1024`, porque el razonamiento
  de los modelos 5.5 cuenta para `max_tokens`.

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

[0.3.0]: https://github.com/dglvz/promptcheck/releases/tag/v0.3.0
[0.2.0]: https://github.com/dglvz/promptcheck/releases/tag/v0.2.0
[0.1.0]: https://github.com/dglvz/promptcheck/releases/tag/v0.1.0
