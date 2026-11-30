# promptcheck

[![CI](https://github.com/dglvz/promptcheck/actions/workflows/ci.yml/badge.svg)](https://github.com/dglvz/promptcheck/actions/workflows/ci.yml)

Mini framework para evaluar prompts de Claude como si fueran pruebas unitarias: suites en YAML, comparación de modelos, costos y detección de regresiones en CI.

## Uso

Para empezar en un proyecto, `init` crea una suite de ejemplo (`evals/ejemplo.yaml`, contra
Claude Haiku 5.5 y sin juez, así que cuesta centavos), agrega `.promptcheck/` al `.gitignore` y
crea un workflow de GitHub Actions (`.github/workflows/promptcheck.yml`). Nunca sobrescribe un
archivo que ya existe.

```bash
npx promptcheck init
```

```bash
export ANTHROPIC_API_KEY=...        # solo se lee del entorno
promptcheck run                     # corre todas las suites de evals/
promptcheck run evals/tickets.yaml  # una suite
promptcheck run evals/ --model claude-haiku-5-5 --trials 5
```

Una suite es un YAML con modelos, prompt y casos de prueba:

```yaml
name: Clasificación de tickets de soporte
models:
  - id: claude-opus-5-5
    effort: medium
  - claude-haiku-5-5
defaults:
  trials: 3 # repeticiones por caso y modelo
prompt:
  system: file://prompts/clasificador.md
  user: "Ticket del cliente:\n{{texto}}"
cases:
  - id: correo-reset
    vars: { texto: "No me llega el correo para cambiar la contraseña" }
    expect:
      - type: json_schema
        schema: file://schemas/ticket.json
      - type: json_path_equals
        path: categoria
        value: cuenta
thresholds:
  pass_rate: 0.9
```

En [`examples/`](examples/) hay tres suites reales (clasificar tickets, extraer datos de
facturas y resumir con juez LLM) para ver cómo se combinan las aserciones.

### Matriz de modelos

Cada caso corre contra cada modelo de `models`, `trials` veces. Un modelo con `effort` se identifica como `id@effort` en los trials y en el reporte, así que se puede comparar el mismo modelo con distintos esfuerzos:

```yaml
models:
  - { id: claude-haiku-5-5, effort: low }
  - { id: claude-haiku-5-5, effort: high }
```

Con más de un modelo, el reporte agrega la matriz caso × modelo (`3/3 ✔`, `1/3 ~` inestable, `0/3 ✘`). `--model claude-haiku-5-5` elige todas las variantes de ese id; `--model claude-haiku-5-5@high`, solo esa.

### Flags de `run`

| Flag                | Qué hace                                                                         |
| ------------------- | -------------------------------------------------------------------------------- |
| `-m, --model <ids>` | Solo estos modelos, por id o `id@effort` (repetible o separados por comas)       |
| `-c, --case <ids>`  | Solo estos casos (repetible o separados por comas)                               |
| `-t, --trials <n>`  | Repeticiones por caso y modelo (reemplaza la de la suite)                        |
| `--concurrency <n>` | Llamadas simultáneas a la API (por defecto 4)                                    |
| `--max-cost <usd>`  | Deja de llamar a la API al llegar a ese gasto (código de salida 3)               |
| `--dry-run`         | Estima el costo contando tokens, sin generar respuestas                          |
| `--out <carpeta>`   | Dónde escribir `run.json` y `report.html` (por defecto `.promptcheck/last-run/`) |
| `--ci`              | Compara con el baseline, escribe el resumen de GitHub y falla si hay regresión   |
| `--no-cache`        | No usa la caché de respuestas (ni lee ni guarda)                                 |
| `--no-color`        | Salida sin colores                                                               |

### Aserciones

`equals`, `contains`, `not_contains`, `regex`, `max_length`, `json_valid`, `json_schema`, `json_path_equals`, `latency_below`, `cost_below` y `llm_judge` (otro modelo califica con una rúbrica; requiere una sección `judge` en la suite). Un trial aprueba si **todas** sus aserciones aprueban y la respuesta terminó normalmente (un rechazo o un corte por `max_tokens` no aprueban).

### Cómo se calcula la aprobación

- **Tasa del caso**: trials aprobados / trials ejecutados.
- **Tasa de la suite** (por modelo): promedio de las tasas de sus casos; cada caso pesa igual.
- **Caso inestable**: aprueba en unos trials y falla en otros; suele indicar un prompt ambiguo.
- La suite aprueba si todos sus modelos llegan a `thresholds.pass_rate`.

### Prompt caching

Con `defaults.cache_system: true`, el system prompt se envía marcado como cacheable; el juez LLM
cachea siempre sus instrucciones y la rúbrica. Dos detalles que promptcheck resuelve por ti:

- **Peticiones en paralelo:** una entrada de caché solo se puede leer cuando la primera respuesta
  que la escribe empezó a llegar. Por eso el primer trial de cada prefijo (modelo + `effort` +
  system) corre solo y los demás de ese prefijo esperan; sin eso, todos pagarían la escritura.
- **Mínimo cacheable:** un prefijo más corto que el mínimo del modelo (512 tokens en los modelos
  5.5) no se cachea, sin error. El reporte muestra la columna _Caché (lect/escr)_ y avisa si
  `cache_system` estaba activo y no se cacheó nada.

### Costo

El costo de cada trial y de cada llamada al juez se calcula con los tokens que devuelve la API
(entrada, salida, lectura y escritura de caché) y la tabla de `src/pricing/prices.ts`, que tiene
los precios de la API first-party y la fecha en que se copiaron. El reporte separa el costo del
prompt del costo del juez.

- Un modelo que no está en la tabla tiene costo **desconocido**, nunca 0: el reporte lo avisa y
  `cost_below` queda como "no evaluable".
- Claude Haiku 5.5 cobra más cuando el prompt pasa de 100.000 tokens (contando las lecturas y
  escrituras de caché); el cálculo elige el tramo en cada petición.
- No incluye fast mode, Batches ni el recargo de `inference_geo: "us"`.

### Caché de respuestas

Cada respuesta se guarda en `.promptcheck/cache/` (ignorado en git). Si vuelves a correr la suite
sin cambiar el prompt, el trial usa la respuesta guardada en vez de llamar a la API: sirve para
ajustar aserciones o rúbricas sin pagar de nuevo.

- La clave es un SHA-256 del modelo, el system, el mensaje del usuario, `max_tokens`, el `effort`
  y el número de trial. Cambiar cualquiera de ellos pide una respuesta nueva; con `trials: 3` se
  guardan tres respuestas distintas.
- Solo se guardan respuestas completas (también los rechazos y los cortes por `max_tokens`); un
  error de la API nunca.
- El reporte dice cuántos trials vinieron de la caché: no suman tokens ni costo en esa corrida,
  aunque `cost_below` y `latency_below` se evalúan con los valores de la respuesta original.
- El juez LLM no se cachea: vuelve a evaluar cada respuesta.
- `--no-cache` pide todo de nuevo sin leer ni guardar. Para borrar la caché, elimina la carpeta
  `.promptcheck/cache/`.

### Estimar y limitar el gasto

Antes de una corrida grande, `--dry-run` muestra cuánto costaría sin generar respuestas:

```
promptcheck run evals/ --trials 5 --dry-run
```

- Cuenta los tokens de entrada con `messages.countTokens` (gratis; una vez por petición distinta)
  y toma `max_tokens` como cota de la salida: el costo va de un mínimo sin salida a un máximo con
  `max_tokens` de salida, sin contar el ahorro del prompt caching.
- Los trials que ya están en la caché de respuestas figuran aparte y no cuestan nada.
- Las llamadas al juez se cuentan pero no se estiman, porque su entrada incluye la respuesta.

`--max-cost <usd>` pone un tope al gasto de la corrida (trials y juez, todas las suites):

- Suma el costo real de cada llamada al terminar y, al llegar al tope, no lanza llamadas nuevas.
  Las que ya estaban en curso terminan, así que el gasto final puede pasarse un poco.
- Los trials que quedaron sin hacer figuran como omitidos, el reporte es parcial y la CLI sale
  con código 3 sin correr las suites restantes.
- Necesita el precio de cada modelo (y del juez): si falta alguno, es un error de configuración
  antes de gastar.

### Reportes

Cada `run` escribe dos archivos en `.promptcheck/last-run/` (o en la carpeta de `--out`), también
si la corrida se detuvo:

- **`run.json`**: todo el detalle por trial (entrada, aserciones, respuesta completa,
  calificaciones, tokens, costo y si vino de la caché), con metadatos de la corrida y
  `formatVersion`. Es la fuente del HTML y, más adelante, del baseline y la calibración.
- **`report.html`**: un único archivo sin recursos externos, para abrir en el navegador. Tiene el
  resumen por modelo, la matriz caso × modelo, filtros por estado (no aprobados, inestables,
  errores, de caché…), búsqueda por caso o modelo y, en cada trial, la entrada, la respuesta
  completa y la razón de cada aserción.

`promptcheck report <run.json>` regenera el HTML desde un JSON sin llamar a la API (por defecto,
`report.html` junto al JSON; `-o` para otra ruta). `--dry-run` no escribe reportes.

### Baseline y modo CI

El baseline es una corrida de referencia para detectar regresiones al cambiar un prompt o un
modelo:

```
promptcheck run evals/          # corrida que quieres tomar como referencia
promptcheck baseline save       # guarda evals/.baseline/<suite>.json; versiónalo en git
```

- Guarda solo las tasas de aprobación por modelo y por caso (nada de prompts ni respuestas), en
  `.baseline/<suite>.json` junto a cada suite. Toma `.promptcheck/last-run/run.json` o el
  `run.json` que le indiques.
- No guarda una corrida incompleta (detenida por un error fatal o por `--max-cost`) y avisa si
  estaba filtrada con `--model` o `--case`.

`promptcheck run --ci` compara cada suite con su baseline:

- Hay **regresión** si la tasa de un modelo cae más de `thresholds.max_regression` (por defecto
  5 puntos), o si un caso que aprobaba en todos sus trials ahora falla en todos.
- Sale con código 1 si hay regresión o alguna suite queda bajo `pass_rate`.
- Muestra la tabla de diferencias y los casos que dejaron de aprobar. Los modelos nuevos (o con
  otro `effort`) y las suites sin baseline se informan, pero no fallan.
- No usa colores, y en GitHub Actions agrega un resumen en Markdown a `$GITHUB_STEP_SUMMARY`.
- Un baseline inválido es un error de configuración (código 2) antes de gastar.

#### En GitHub Actions

El workflow que crea `init` corre `promptcheck run evals --ci --max-cost 1` en cada PR que toque
`evals/` y sube el reporte como artefacto. Necesita el secreto `ANTHROPIC_API_KEY` en el repo y
un baseline versionado. Los PR que vienen de un fork se saltan, porque no reciben secretos.

También hay una Action compuesta en [`action/action.yml`](action/action.yml):

```yaml
- uses: actions/checkout@v7
- uses: dglvz/promptcheck/action@v0.3.0
  with:
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
    paths: evals # suites o carpetas, separadas por espacios
    max-cost: "1" # tope en USD
```

Sus inputs se pasan al comando como variables de entorno, nunca interpolados dentro de `run:`,
para que un valor con comillas o `;` no se ejecute como comando. El reporte subido tiene los
prompts y las respuestas: desactívalo con `upload-report: "false"` si los casos son sensibles.

### Calibrar el juez

Un juez LLM también se equivoca. Antes de confiar en una suite con `llm_judge`, conviene medir
cuánto coincide con tu propio criterio:

```
promptcheck run evals/tickets.yaml --trials 5   # una corrida con suficientes respuestas
promptcheck calibrate export                    # escribe calibration.yaml
# completa human: pass|fail en cada ítem
promptcheck calibrate compare                   # compara tus etiquetas con el juez
```

- `export` toma las calificaciones del juez de la última corrida (o del `run.json` que le
  indiques) y elige 25 (`-n` para otro número): mitad aprobadas y mitad reprobadas por el juez
  cuando se puede, repartidas entre casos y modelos. Si la corrida tiene varias suites con juez,
  elige una con `--suite`.
- Cada ítem tiene la rúbrica, la entrada, la respuesta y un `human:` vacío. Los veredictos del
  juez van al final del archivo, aparte, para etiquetar sin verlos.
- No reemplaza un `calibration.yaml` existente sin `--force`, para no perder etiquetas.
- `compare` muestra la concordancia, los falsos positivos (el juez aprobó lo que tú reprobaste),
  los falsos negativos, la kappa de Cohen (concordancia descontando el azar) y cada desacuerdo
  con la razón del juez. Los ítems sin etiqueta no se cuentan.
- Si la concordancia es menor que 85 %, recomienda revisar la rúbrica y sale con código 1.

El archivo tiene las respuestas completas: no lo versiones si incluyen datos sensibles.

### Códigos de salida

| Código | Significado                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| `0`    | Todo aprobado                                                                                                 |
| `1`    | Alguna suite bajo el umbral o, con `--ci`, con regresión; en `calibrate compare`, concordancia menor que 85 % |
| `2`    | Error de configuración (YAML inválido, ruta o flag incorrectos)                                               |
| `3`    | Tope de gasto alcanzado (`--max-cost`)                                                                        |
| `4`    | Error de API no recuperable (credenciales, facturación, petición inválida)                                    |

Todas las suites se validan **antes** de llamar a la API: un error de configuración nunca gasta tokens.

> ⚠️ Los reportes contienen los prompts y las respuestas completos: no los versiones si incluyen datos sensibles.

## Documentación

- [Formato de las suites](docs/formato.md): referencia completa del YAML.
- [Calificadores](docs/calificadores.md): cada aserción y el juez LLM.
- [promptcheck en CI](docs/ci.md): baseline, `--ci`, workflow y GitHub Action.
- [Diseño](docs/diseño.md): arquitectura y decisiones (variabilidad, juez, fallbacks, costos).
- [Suites de ejemplo](examples/README.md).

## Desarrollo

Requiere Node.js 24 o superior.

```bash
npm install
npm run check   # lint + formato + tipos + pruebas + build
```

| Script                  | Qué hace                                                           |
| ----------------------- | ------------------------------------------------------------------ |
| `npm run build`         | Empaqueta la CLI en ESM con tsup                                   |
| `npm run typecheck`     | `tsc --noEmit`                                                     |
| `npm run lint`          | ESLint (reglas estrictas con tipos)                                |
| `npm run format:check`  | Prettier en modo verificación                                      |
| `npm test`              | Vitest (nunca llama a la API: usa `FakeProvider`)                  |
| `npm run test:coverage` | Vitest con cobertura (v8)                                          |
| `npm run smoke`         | Prueba de humo **real** contra Haiku 5.5 (manual, cuesta centavos) |

## Licencia

[MIT](LICENSE)
