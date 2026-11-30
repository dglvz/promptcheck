/**
 * Archivos que crea `promptcheck init`. Viven como texto en el código (y no como archivos
 * sueltos) para que viajen dentro del bundle de tsup sin pasos de copia.
 */

/** Suite de ejemplo: barata (Haiku 5.5 con `effort: low`, 2 trials) y sin juez LLM. */
export const EXAMPLE_SUITE = `# Suite de ejemplo de promptcheck. Córrela con: npx promptcheck run
# Formato completo: https://github.com/dglvz/promptcheck#uso
name: Clasificación de tickets de soporte
models:
  # effort fija cuánto razona el modelo; low alcanza para clasificar y es lo más barato.
  - { id: claude-haiku-5-5, effort: low }
defaults:
  trials: 2 # repeticiones por caso y modelo: un prompt ambiguo falla en algunas
  # Los modelos 5.5 siempre razonan antes de responder, y ese razonamiento cuenta para
  # max_tokens: un tope muy bajo corta la respuesta.
  max_tokens: 1024
prompt:
  system: |
    Clasificas tickets de soporte de una app de pagos.
    Responde solo con un objeto JSON, sin texto alrededor, con esta forma:
    {"categoria": "cuenta" | "pagos" | "bug" | "otro", "urgente": true | false}
    Un ticket es urgente si el cliente no puede usar la app o perdió dinero.
  user: "Ticket del cliente:\\n{{texto}}"
cases:
  - id: reset-contrasena
    vars: { texto: "No me llega el correo para cambiar la contraseña." }
    expect:
      - type: json_valid
      - type: json_path_equals
        path: categoria
        value: cuenta
  - id: cobro-doble
    vars: { texto: "Me cobraron dos veces la misma compra y no tengo saldo." }
    expect:
      - type: json_path_equals
        path: categoria
        value: pagos
      - type: json_path_equals
        path: urgente
        value: true
  - id: app-se-cierra
    vars: { texto: "La app se cierra sola cada vez que abro el historial." }
    expect:
      - type: json_schema
        schema:
          type: object
          required: [categoria, urgente]
          properties:
            categoria: { enum: [cuenta, pagos, bug, otro] }
            urgente: { type: boolean }
      - type: json_path_equals
        path: categoria
        value: bug
  # Para calificar con otro modelo según una rúbrica, agrega una sección \`judge\`:
  #
  #   judge:
  #     model: claude-sonnet-5-5
  #     effort: low
  #
  # y una aserción como esta en el caso:
  #
  #   - type: llm_judge
  #     rubric: "Explica en una frase por qué es urgente."
thresholds:
  pass_rate: 0.9 # la suite aprueba si el 90 % de los trials aprueba
`;

/** Lo que `init` agrega al \`.gitignore\`: caché y reportes, que tienen prompts y respuestas. */
export const GITIGNORE_ENTRY = ".promptcheck/";

export const GITIGNORE_BLOCK = `# promptcheck: caché de respuestas y reportes (contienen prompts y respuestas)
${GITIGNORE_ENTRY}
`;

/**
 * Workflow de GitHub Actions para el proyecto del usuario. Fija la versión de promptcheck con
 * la que se generó, para que una versión nueva no cambie el resultado del CI sin aviso.
 */
export function workflowTemplate(version: string): string {
  return `# Corre las suites de promptcheck en cada PR que cambie evals/ y falla si hay regresión.
#
# Antes de usarlo:
# 1. Agrega el secreto ANTHROPIC_API_KEY en Settings → Secrets and variables → Actions.
# 2. Guarda un baseline y versiónalo: npx promptcheck run && npx promptcheck baseline save
#
# Cada corrida llama a la API y cuesta dinero: --max-cost pone un tope en USD.
name: promptcheck

on:
  pull_request:
    paths: ["evals/**"]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  evals:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    # Los PR que vienen de un fork no reciben secretos: no hay API key con que correr.
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - name: Correr las suites
        run: npx --yes promptcheck@${version} run evals --ci --max-cost 1
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
      # El reporte tiene los prompts y las respuestas completos: lo puede descargar quien pueda
      # leer el repo (en uno público, cualquiera). Quita este paso si tus casos son sensibles.
      - name: Subir el reporte
        if: always()
        uses: actions/upload-artifact@v7
        with:
          name: promptcheck-report
          path: .promptcheck/last-run/
          retention-days: 7
`;
}
