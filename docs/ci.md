# promptcheck en CI

El objetivo es que un cambio de prompt o de modelo que empeora la calidad haga fallar el PR,
igual que una prueba unitaria.

## 1. Guardar un baseline

```bash
promptcheck run evals/          # corrida de referencia
promptcheck baseline save       # escribe evals/.baseline/<suite>.json
git add evals/.baseline && git commit -m "chore: baseline de evals"
```

El baseline guarda solo tasas de aprobación por modelo y por caso, sin prompts ni respuestas,
así que se puede versionar. No se guarda una corrida incompleta (detenida por un error fatal o
por `--max-cost`). Si la corrida se filtró con `--model` o `--case`, el baseline solo tiene esos
modelos y casos.

Vuelve a guardarlo cuando cambies el prompt a propósito y aceptes el nuevo resultado.

## 2. Correr en modo CI

```bash
promptcheck run evals/ --ci --max-cost 1
```

- Compara cada suite con su baseline. Hay **regresión** si la tasa de un modelo cae más de
  `thresholds.max_regression` (por defecto 5 puntos) o si un caso que aprobaba en todos sus
  trials ahora falla en todos.
- Sale con **1** si hay regresión o si alguna suite queda bajo `pass_rate`, con **3** si se
  alcanzó el tope de gasto y con **4** ante un error de API no recuperable.
- Los modelos nuevos (o con otro `effort`) y las suites sin baseline se informan, pero no
  fallan.
- Sin colores. En GitHub Actions agrega un resumen en Markdown a `$GITHUB_STEP_SUMMARY`.

## 3. GitHub Actions

`promptcheck init` crea `.github/workflows/promptcheck.yml`:

- Corre en cada PR que toque `evals/` y a mano (`workflow_dispatch`).
- Fija la versión de promptcheck con la que se generó.
- Lee la key del secreto `ANTHROPIC_API_KEY` (Settings → Secrets and variables → Actions).
- Se salta los PR que vienen de un fork: no reciben secretos.
- Sube `run.json` y `report.html` como artefacto durante 7 días.

También puedes usar la Action compuesta de [`action/action.yml`](../action/action.yml):

```yaml
- uses: actions/checkout@v7
- uses: dglvz/promptcheck/action@v0.3.0
  with:
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
    paths: evals
    max-cost: "1"
    upload-report: "true"
```

## Costo y ruido

- Cada corrida llama a la API: usa `--max-cost` y estima antes con `--dry-run`.
- La variabilidad del modelo hace que una tasa cambie entre corridas sin que cambie nada. Usa
  varios `trials` y un `max_regression` con margen; un caso inestable (aprueba en unos trials y
  en otros no) suele indicar un prompt ambiguo.
- La caché de respuestas vive en `.promptcheck/` y no se comparte entre corridas del CI, así que
  cada corrida pide respuestas nuevas.

## Seguridad

- La key solo se lee de `ANTHROPIC_API_KEY` y nunca se escribe en reportes ni logs.
- Los reportes contienen los prompts y las respuestas completos. En un repo público, cualquiera
  puede descargar los artefactos: desactiva la subida (`upload-report: "false"` o quita el paso)
  si los casos tienen datos sensibles.
- La Action pasa sus inputs como variables de entorno, nunca interpolados dentro de `run:`, para
  evitar la inyección de comandos.
